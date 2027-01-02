import { AIErrorInfo, BaseLLM, BaseModel, BaseResult, ChatParams, ChatMessage, ChatMessageRole,
         ParallelChatCompletionsCallbacks, GetAIAPIKey, FormatCredentialValuesForAIDriver,
         EmbedTextResult,
         EmbedTextParams,
         EmbedContentParams,
         EmbedContentResult,
         ChatMessageContent,
         BaseEmbeddings,
         EmbeddingInputType,
         ApplyEmbeddingInputPrefix,
         GetActiveAIPrivacyScope,
         RegisterAIPrivacyDirectEvaluator,
         RunWithAuthorizedPrivacyDriver,
         type DirectEndpointPrivacyRequest} from "@memberjunction/ai";
import { SummarizeResult } from "@memberjunction/ai";
import { AIModelConfiguration, DecisionCalibrationEntry, OpenAICompatibleProviderSettings, PlattCalibration } from "@memberjunction/ai";
import { ClassifyResult } from "@memberjunction/ai";
import { ChatResult } from "@memberjunction/ai";
import { BaseEntity, BaseEntityEvent, BaseEngineRegistry, LogError, LogWarning, Metadata, UserInfo, IMetadataProvider, IStartupSink, RegisterForStartup, SharedLoad } from "@memberjunction/core";
import { BaseSingleton, MJGlobal, MJEventType, MJLruCache, NormalizeUUID, ToEpochMs, UUIDsEqual, UUIDSet } from "@memberjunction/global";
import { CredentialEngine } from "@memberjunction/credentials";
import { createHash } from "crypto";
import { ImportFromHost } from "@memberjunction/dynamic-packages";
import { MJAIActionEntity, MJActionEntity,
         MJAIAgentActionEntity, MJAIAgentNoteEntity, MJAIAgentNoteTypeEntity, MJScopedPromptPartEntity, MJScopedPromptConfigEntity,
         MJAIModelActionEntity, MJAIPromptModelEntity, MJAIPromptTypeEntity,
         MJAIResultCacheEntity, MJAIVendorTypeDefinitionEntity, MJArtifactTypeEntity,
         MJEntityAIActionEntity, MJVectorDatabaseEntity, MJVectorIndexEntity, MJAIAgentPromptEntity,
         MJAIAgentTypeEntity, MJAIAgentRequestTypeEntity, MJAIVendorEntity, MJAIModelVendorEntity, MJAIModelTypeEntity,
         MJAIModelCostEntity, MJAIModelPriceTypeEntity, MJAIModelPriceUnitTypeEntity,
         MJAIConfigurationEntity, MJAIConfigurationParamEntity, MJAIAgentStepEntity,
         MJAIAgentStepPathEntity, MJAIAgentStepTypeEntity, MJAIAgentRelationshipEntity, MJAIAgentPermissionEntity,
         MJAIAgentDataSourceEntity, MJAIAgentConfigurationEntity, MJAIAgentExampleEntity,
         MJAICredentialBindingEntity, MJAIModalityEntity, MJAIAgentModalityEntity,
         MJAIModelModalityEntity, MJAIClientToolDefinitionEntity,
         MJAIAgentClientToolEntity, MJAIAgentCategoryEntity, IsInjectableNoteStatus,
         MJAISkillEntity, MJAISkillActionEntity, MJAISkillSubAgentEntity, MJAIAgentSkillEntity, MJAISkillPermissionEntity,
         MJAIPersonaEntity, MJAIPersonaVendorEntity, MJAIModelPersonaEntity, MJAIAgentPersonaEntity,
         MJAIVendorAgreementEntity, MJAIVendorAgreementTermEntity, MJAIVendorAgreementCredentialEntity,
         MJAIPrivacyRequirementEntity, MJAuditLogEntity } from "@memberjunction/core-entities";
import {
    AIEngineBase,
    AIPrivacyPolicyEvaluator,
    AIPrivacyViolationError,
    ReadPrivacyRequirementID,
    ReadDefaultPrivacyRequirementID,
    type CandidatePrivacyEvaluation,
    type EffectivePrivacyRequirement,
    type PrivacyCandidateTarget,
    type PrivacyCredentialSource,
    type PrivacyEvaluationAuditSnapshot,
    type PrivacyRequirementResolutionInput,
    type ResolvedEndpointTerms,
    ResolvedModelPersona,
    ResolvedAgentPersona,
    EffectiveAgentPersona,
    EffectiveAgentPermissions,
    EffectiveAgentProperties,
    StackedAdditionalInstruction,
    AgentStorageAccountResolution,
    AgentStorageAccountSource,
    UserRunnableAgentSummary,
    type ResolvedVendorPreferenceConfig
} from "@memberjunction/ai-engine-base";
export {
    AIPrivacyPolicyEvaluator,
    AIPrivacyViolationError,
    ReadPrivacyRequirementID,
    ReadDefaultPrivacyRequirementID,
    type CandidatePrivacyEvaluation,
    type EffectivePrivacyRequirement,
    type PrivacyCandidateTarget,
    type PrivacyCredentialSource,
    type PrivacyEvaluationAuditSnapshot,
    type PrivacyRequirementResolutionInput,
    type ResolvedEndpointTerms,
} from "@memberjunction/ai-engine-base";
export type { AgentStorageAccountResolution, AgentStorageAccountSource, UserRunnableAgentSummary } from "@memberjunction/ai-engine-base";

/** Result of resolving a credential for a direct AI model invocation while preserving CredentialID. */
export interface ResolvedEngineModelCredential {
    Value: string;
    CredentialID?: string;
    CredentialName?: string;
    Source: PrivacyCredentialSource;
}

/** Options for {@link AIEngine.AssertPrivacyCompliance} and {@link AIEngine.CreateGovernedAIDriver}. */
export interface GovernedAIDriverOptions {
    /** The `MJ: AI Models` entity or ID being invoked. */
    Model?: MJAIModelEntityExtended;
    ModelID?: string;
    /** Optional specific `MJ: AI Model Vendors` inference row or ID. */
    ModelVendor?: MJAIModelVendorEntity;
    ModelVendorID?: string;
    /** Optional `MJ: AI Vendors` ID when `ModelVendor` is omitted. */
    VendorID?: string;
    /** Driver class name (e.g., `'OpenAILLM'`, `'CohereReranker'`, `'OpenAIEmbedding'`). */
    DriverClass: string;
    /** Optional base class token for `ClassFactory.CreateInstance` (defaults to `BaseModel`). */
    BaseClass?: abstract new (...args: never[]) => BaseModel;
    /** Optional extra constructor arguments passed after `apiKey` (e.g., `modelName` for `BaseReranker`). */
    ExtraConstructorArgs?: ReadonlyArray<unknown>;
    /** Optional explicit API key override (e.g., caller-supplied key or resolved key). */
    APIKey?: string;
    /** Optional explicit `MJ: Credentials.ID` associated with `APIKey`. */
    CredentialID?: string | null;
    /** Source classification of the credential when `APIKey` is supplied explicitly. */
    CredentialSource?: PrivacyCredentialSource;
    /** Optional `AIPrivacyRequirement.ID` demanded by this call (tighten-only). */
    PrivacyRequirementId?: string | null;
    /** Optional `AIConfiguration.ID` for configuration-level privacy requirements. */
    ConfigurationId?: string | null;
    /** Optional `AIAgent.ID` for agent-level privacy requirements. */
    AgentId?: string | null;
    /** Optional inherited requirement IDs (in addition to active `AsyncLocalStorage` scope). */
    InheritedRequirementIds?: ReadonlyArray<string>;
    /** Whether the call uses provider-hosted add-on features (e.g., web search grounding). */
    HasVendorAddOnFeatures?: boolean;
    /** Subsystem label recorded in `MJ: Audit Logs` for non-prompt evaluations. */
    Subsystem?: string;
    /** User context for credential resolution and audit logging. */
    ContextUser?: UserInfo;
    /** Optional `OpenAICompatibleProviderSettings` for `OpenAICompatibleLLM` drivers. */
    OpenAICompatibleConfig?: OpenAICompatibleProviderSettings;
}
import { ReadStoredVector, SimpleVectorService, VectorInputEntry } from "@memberjunction/ai-vectors-memory";
import { NoteEmbeddingMetadata, NoteMatchResult } from "./types/NoteMatchResult";
import { ExampleEmbeddingMetadata, ExampleMatchResult } from "./types/ExampleMatchResult";
import { ActionEngineBase } from "@memberjunction/actions-base";
import type { AgentUserPolicySettingsSchema } from "@memberjunction/ai-core-plus";
import { MJAIAgentEntityExtended, MJAIModelEntityExtended, MJAIPromptEntityExtended, MJAIPromptCategoryEntityExtended, type DecisionAnsweringModel, type DecisionCalibrationKey } from "@memberjunction/ai-core-plus";


/**
 * @deprecated AI Actions are deprecated. Use AIPromptRunner with the new AI Prompt system instead.
 */
export class AIActionParams {
    actionId: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    modelId: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    modelName?: string  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    systemPrompt?: string  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    userPrompt?: string  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}

/**
 * @deprecated Entity AI Actions are deprecated. Use AIPromptRunner with the new AI Prompt system instead.
 */
export class EntityAIActionParams extends AIActionParams {
    entityAIActionId: string  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    entityRecord: BaseEntity  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Resolves a registered `BaseLLM` subclass for `driverClass` via `ClassFactory.CreateInstance`
 * (preserving compatibility with test harnesses such as `TestLLM` that intercept `CreateInstance`)
 * and fails fast with an actionable configuration error when the factory returns `null` or falls
 * back to abstract `BaseLLM` (which otherwise crashes later with
 * `this.nonStreamingChatCompletion is not a function`).
 *
 * - When **zero** `BaseLLM` drivers are registered process-wide (e.g. missing bootstrap), the error
 *   carries `Fatal` / `canFailover: false` so failover stops immediately instead of walking
 *   hundreds of candidates.
 * - When **other** `BaseLLM` drivers are registered, the error carries `Retriable` /
 *   `canFailover: true` with `immediateFailover` (without `skipVendorInFailover`, so other
 *   registered driver classes on the same vendor remain eligible) so failover skips this
 *   unregistered candidate immediately and proceeds to the next candidate.
 */
export function CreateRegisteredLLMInstance(
    driverClass: string,
    apiKey: string | undefined,
    openAICompatibleConfig?: OpenAICompatibleProviderSettings | null
): BaseLLM {
    const instance = openAICompatibleConfig
        ? MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, driverClass, apiKey, openAICompatibleConfig)
        : MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, driverClass, apiKey);

    const isAbstractFallback = !instance
        || instance.constructor === BaseLLM
        || (
            instance.constructor?.name === 'BaseLLM'
            && typeof Reflect.get(instance, 'nonStreamingChatCompletion') !== 'function'
        );
    if (!isAbstractFallback) {
        return instance;
    }

    const totalRegistrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseLLM).length;
    const hint = totalRegistrations === 0
        ? ' No BaseLLM providers are registered in this process — ensure @memberjunction/server-bootstrap (or @memberjunction/mj-class-registrations and the required provider packages) is imported before running prompts.'
        : ` Ensure the provider package for '${driverClass}' is installed and imported.`;
    const error: Error & { errorInfo?: AIErrorInfo } = new Error(
        `Missing LLM provider registration for driver class '${driverClass}'.${hint}`
    );
    // Omit `error` self-reference on `errorInfo` to avoid circular JSON serialization in prompt-run logging.
    error.errorInfo = totalRegistrations === 0
        ? {
              errorType: 'InvalidRequest',
              severity: 'Fatal',
              canFailover: false,
              context: { provider: driverClass, errorName: error.name, errorConstructor: error.constructor.name },
          }
        : {
              errorType: 'ModelError',
              severity: 'Retriable',
              canFailover: true,
              context: {
                  provider: driverClass,
                  errorName: error.name,
                  errorConstructor: error.constructor.name,
                  immediateFailover: true,
              },
          };
    throw error;
}

/**
 * Server-side AI Engine that wraps AIEngineBase and adds server-only capabilities.
 *
 * This class uses composition (containment) rather than inheritance to avoid duplicate
 * data loading. It delegates all base functionality to AIEngineBase.Instance while
 * adding server-specific features like embeddings, vector search, and LLM execution.
 *
 * @description ONLY USE ON SERVER-SIDE. For metadata only, use the AIEngineBase class which can be used anywhere.
 */
@RegisterForStartup({
    deferred: true,
    deferredDelay: 15000,
    description: "Server-side AI Engine and Embeddings Pre-Warming"
})
export class AIEngine extends BaseSingleton<AIEngine> implements IStartupSink {
    public readonly EmbeddingModelTypeName: string = 'Embeddings';
    public readonly LocalEmbeddingModelVendorName: string = 'LocalEmbeddings';

    private _provider: IMetadataProvider | null = null;

    /**
     * Optional metadata provider override. Callers should set
     * `AIEngine.Instance.Provider = providerToUse` before invoking entity-AI execution methods
     * in multi-provider contexts. Falls back to the global default provider when unset.
     */
    public get Provider(): IMetadataProvider {
        return this._provider ?? (new Metadata() as unknown as IMetadataProvider);
    }
    public set Provider(value: IMetadataProvider | null) {
        this._provider = value;
    }

    // Vector service for note embeddings - initialized during Config
    private _noteVectorService: SimpleVectorService<NoteEmbeddingMetadata> | null = null;

    // Vector service for example embeddings - initialized during Config
    private _exampleVectorService: SimpleVectorService<ExampleEmbeddingMetadata> | null = null;

    // Actions loaded from database
    private _actions: MJActionEntity[] = [];

    // Tracks whether the lazily-generated local embeddings (notes, examples) have been built
    private _embeddingsGenerated: boolean = false;

    /**
     * In-memory query embedding cache.
     *
     * - LRU eviction (5000-entry default) — keeps hot queries warm across bursts.
     * - Stores the in-flight `Promise<EmbedTextResult>` so concurrent callers
     *   for the same key share one inference rather than racing.
     * - Cache keys are `${modelID}|sha256(text)` so a 50KB text doesn't pin
     *   its full string in the Map.
     * - Failed promises are evicted via `Delete` so we don't trap negative
     *   results.
     */
    private _embeddingCache: MJLruCache<string, Promise<EmbedTextResult | null>> = new MJLruCache({ maxSize: 5000 });

    /**
     * Clears all cached text embeddings.
     */
    public ClearEmbeddingCache(): void {
        this._embeddingCache.Clear();
    }

    /**
     * Builds a bounded, collision-resistant cache key for one embedding request. `text` is the
     * prepared (prefixed) text. The input type is part of the key because a hosted driver maps it
     * natively (an omitted one can differ from `'document'`), and dimensions change the vector.
     * Hashing the text keeps Map memory bounded regardless of text size.
     */
    private buildEmbeddingCacheKey(modelId: string, text: string, inputType?: EmbeddingInputType, dimensions?: number): string {
        const hash = createHash('sha256').update(text).digest('hex');
        return `${modelId}|${inputType ?? ''}|${dimensions ?? ''}|${hash}`;
    }

    // Loading state management
    private _loaded: boolean = false;
    /** Shares concurrent loads; a forced `Config(true)` always gets a load that starts after it. */
    private readonly _load = new SharedLoad();
    private _contextUser: UserInfo | undefined;

    // ========================================================================
    // Agent base-catalog cache (perf — server-only)
    // ========================================================================
    // Caches the "base" prompt-template catalog for an agent (resolved sub-agents + actions and
    // their formatted markdown) which is INVARIANT across runs/steps for a given agent. BaseAgent
    // rebuilt all of this on every prompt step; this lets the no-override fast path reuse it.
    // The cache lives here (server-only AIEngine) rather than AIEngineBase because the catalog
    // holds action/sub-agent domain objects and AIEngineBase is client+server (no actions dep).
    // The VALUE shape is owned by BaseAgent — stored loosely as `object` and read back via a
    // caller-supplied generic to avoid a cross-package type edge (and without using `any`).
    private _agentBaseCatalogCache: Map<string, object> = new Map();
    private _agentCatalogListenerSetUp: boolean = false;
    /** Entities whose change must coarse-invalidate the agent base-catalog cache (lowercased). */
    private static readonly agentCatalogInvalidatingEntities: ReadonlySet<string> = new Set([
        'mj: ai agents',
        'mj: ai agent actions',
        'mj: ai agent relationships',
        'mj: ai agent types',
        'mj: ai agent configurations',
        'mj: ai agent permissions',
        'mj: ai agent personas',
        'mj: ai agent skills',
    ]);

    /**
     * Returns the cached base catalog for an agent, or undefined if not yet built / invalidated.
     * The shape is defined and typed by the caller (BaseAgent) — pass the concrete type as `T`.
     */
    public GetAgentBaseCatalog<T extends object>(agentID: string): T | undefined {
        this.ensureAgentCatalogListener();
        return this._agentBaseCatalogCache.get(agentID) as T | undefined;
    }

    /** Stores the base catalog for an agent (built once, reused across runs until invalidated). */
    public SetAgentBaseCatalog(agentID: string, catalog: object): void {
        this.ensureAgentCatalogListener();
        this._agentBaseCatalogCache.set(agentID, catalog);
    }

    /** Wipes the entire agent base-catalog cache and user runnable agent directory cache. Called on relevant entity changes and on reload. */
    public ClearAgentBaseCatalogCache(): void {
        this._agentBaseCatalogCache.clear();
        this.Base.ClearUserRunnableAgentDirectoryCache();
    }

    /**
     * Subscribes (once) to MJGlobal BaseEntity events and coarse-wipes the agent base-catalog
     * cache whenever an AI Agent / Agent Action / Agent Relationship / Agent Type row is
     * saved, deleted, or remote-invalidated. A global wipe is intentional — rebuilds are cheap
     * and these entities change rarely, so fine-grained per-agent invalidation isn't worth it.
     */
    private ensureAgentCatalogListener(): void {
        if (this._agentCatalogListenerSetUp) return;
        this._agentCatalogListenerSetUp = true;
        try {
            MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
                if (event.event === MJEventType.ComponentEvent && event.eventCode === BaseEntity.BaseEventCode) {
                    const e = event.args as BaseEntityEvent;
                    if (e?.type === 'save' || e?.type === 'delete' || e?.type === 'remote-invalidate') {
                        const name = e.baseEntity?.EntityInfo?.Name?.toLowerCase().trim();
                        if (name && AIEngine.agentCatalogInvalidatingEntities.has(name)) {
                            this.ClearAgentBaseCatalogCache();
                        }
                    }
                }
            });
        } catch (err) {
            LogError(err);
        }
    }

    public static get Instance(): AIEngine {
        return super.getInstance<AIEngine>();
    }

    /**
     * Executes the background startup sequence. This method is called automatically
     * by the StartupManager. It runs AIEngine configuration and pre-warms the local
     * embedding models and vector caches.
     *
     * @param contextUser The authenticated user context (system/boot user context)
     * @param provider Optional metadata provider override
     */
    public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        // Load the AI configuration and base metadata
        await this.Config(false, contextUser, provider);

        // Pre-generate local note/example embeddings in the background.
        // Agent/Action discovery now goes through Provider.SearchEntity (daily-synced
        // EntityDocument vectors), so they are no longer embedded here.
        await this.ensureEmbeddingsGenerated();
    }

    // ========================================================================
    // Delegated Properties from AIEngineBase
    // All base metadata is accessed through AIEngineBase.Instance
    //
    // 🚨 THIS CLASS IS A FACADE, NOT A SUBCLASS — the delegation below is the
    // ONLY thing that makes AIEngineBase's surface reachable as
    // `AIEngine.Instance.X`. When a public member is added to AIEngineBase,
    // add its one-line delegate here too, or every server-side caller gets
    // `Property 'X' does not exist on type 'AIEngine'` at compile time.
    // The rationale for composition-over-inheritance is on the AIEngineBase
    // class docblock (packages/AI/BaseAIEngine/src/BaseAIEngine.ts).
    // ========================================================================

    /** Access to the underlying AIEngineBase instance */
    protected get Base(): AIEngineBase {
        return AIEngineBase.Instance;
    }

    /** Returns true if both the base engine and server capabilities are loaded */
    public get Loaded(): boolean {
        return this._loaded && this.Base.Loaded;
    }

    // Delegate all AIEngineBase public getters
    public get Agents(): MJAIAgentEntityExtended[] { return this.Base.Agents; }
    public get AgentRelationships(): MJAIAgentRelationshipEntity[] { return this.Base.AgentRelationships; }
    public get AgentTypes(): MJAIAgentTypeEntity[] { return this.Base.AgentTypes; }
    public get AgentStepTypes(): MJAIAgentStepTypeEntity[] { return this.Base.AgentStepTypes; }
    public GetAgentStepTypeByName(name: string): MJAIAgentStepTypeEntity | undefined { return this.Base.GetAgentStepTypeByName(name); }
    public get AgentRequestTypes(): MJAIAgentRequestTypeEntity[] { return this.Base.AgentRequestTypes; }
    public get AgentCategories(): MJAIAgentCategoryEntity[] { return this.Base.AgentCategories; }
    public get AgentActions(): MJAIAgentActionEntity[] { return this.Base.AgentActions; }
    public get AgentPrompts(): MJAIAgentPromptEntity[] { return this.Base.AgentPrompts; }
    public get Skills(): MJAISkillEntity[] { return this.Base.Skills; }
    public get SkillActions(): MJAISkillActionEntity[] { return this.Base.SkillActions; }
    public get SkillSubAgents(): MJAISkillSubAgentEntity[] { return this.Base.SkillSubAgents; }
    public get AgentSkills(): MJAIAgentSkillEntity[] { return this.Base.AgentSkills; }
    public get SkillPermissions(): MJAISkillPermissionEntity[] { return this.Base.SkillPermissions; }
    public GetSkillsForAgent(agent: MJAIAgentEntityExtended, user?: UserInfo): MJAISkillEntity[] { return this.Base.GetSkillsForAgent(agent, user); }
    /** Double-gated self-activation set — see {@link AIEngineBase.GetAutoActivatableSkillsForAgent}. */
    public GetAutoActivatableSkillsForAgent(agent: MJAIAgentEntityExtended, user?: UserInfo): MJAISkillEntity[] { return this.Base.GetAutoActivatableSkillsForAgent(agent, user); }
    public GetSkillActionIDs(skillID: string): string[] { return this.Base.GetSkillActionIDs(skillID); }
    public GetSkillExposedActionIDs(skillID: string): string[] { return this.Base.GetSkillExposedActionIDs(skillID); }
    public GetSkillBriefingActionIDs(skillID: string): string[] { return this.Base.GetSkillBriefingActionIDs(skillID); }
    public GetBriefingActionsForAgent(agent: MJAIAgentEntityExtended, user?: UserInfo): Array<{ skill: MJAISkillEntity; actionID: string }> { return this.Base.GetBriefingActionsForAgent(agent, user); }
    public GetSkillSubAgentIDs(skillID: string): string[] { return this.Base.GetSkillSubAgentIDs(skillID); }
    public get AgentConfigurations(): MJAIAgentConfigurationEntity[] { return this.Base.AgentConfigurations; }
    public get AgentNoteTypes(): MJAIAgentNoteTypeEntity[] { return this.Base.AgentNoteTypes; }
    public get AgentPermissions(): MJAIAgentPermissionEntity[] { return this.Base.AgentPermissions; }
    public get AgentNotes(): MJAIAgentNoteEntity[] { return this.Base.AgentNotes; }
    public get ScopedPromptParts(): MJScopedPromptPartEntity[] { return this.Base.ScopedPromptParts; }
    public get ScopedPromptConfigs(): MJScopedPromptConfigEntity[] { return this.Base.ScopedPromptConfigs; }
    public get AgentExamples(): MJAIAgentExampleEntity[] { return this.Base.AgentExamples; }
    public get VendorTypeDefinitions(): MJAIVendorTypeDefinitionEntity[] { return this.Base.VendorTypeDefinitions; }
    public get InferenceProviderTypeID(): string | undefined { return this.Base.InferenceProviderTypeID; }
    public get ModelDeveloperTypeID(): string | undefined { return this.Base.ModelDeveloperTypeID; }
    public IsInferenceProvider(modelVendor: MJAIModelVendorEntity): boolean { return this.Base.IsInferenceProvider(modelVendor); }
    public IsModelDeveloper(modelVendor: MJAIModelVendorEntity): boolean { return this.Base.IsModelDeveloper(modelVendor); }
    public get Vendors(): MJAIVendorEntity[] { return this.Base.Vendors; }
    public get ModelVendors(): MJAIModelVendorEntity[] { return this.Base.ModelVendors; }
    // O(1) lookup indexes — delegated from AIEngineBase (see those getters for semantics)
    public get ModelsByID(): Map<string, MJAIModelEntityExtended> { return this.Base.ModelsByID; }
    public get VendorsByID(): Map<string, MJAIVendorEntity> { return this.Base.VendorsByID; }
    public get ModelTypesByID(): Map<string, MJAIModelTypeEntity> { return this.Base.ModelTypesByID; }
    public get ConfigurationsByID(): Map<string, MJAIConfigurationEntity> { return this.Base.ConfigurationsByID; }
    public get ModelVendorsByModelID(): Map<string, MJAIModelVendorEntity[]> { return this.Base.ModelVendorsByModelID; }
    public get PromptModelsByPromptID(): Map<string, MJAIPromptModelEntity[]> { return this.Base.PromptModelsByPromptID; }
    public get CredentialBindings(): MJAICredentialBindingEntity[] { return this.Base.CredentialBindings; }
    public get VendorAgreements(): MJAIVendorAgreementEntity[] { return this.Base.VendorAgreements; }
    public get VendorAgreementTerms(): MJAIVendorAgreementTermEntity[] { return this.Base.VendorAgreementTerms; }
    public get VendorAgreementCredentials(): MJAIVendorAgreementCredentialEntity[] { return this.Base.VendorAgreementCredentials; }
    public get PrivacyRequirements(): MJAIPrivacyRequirementEntity[] { return this.Base.PrivacyRequirements; }
    public get PrivacyRequirementsByID(): Map<string, MJAIPrivacyRequirementEntity> { return this.Base.PrivacyRequirementsByID; }
    public get VendorAgreementsByID(): Map<string, MJAIVendorAgreementEntity> { return this.Base.VendorAgreementsByID; }
    public get ActiveStandardAgreementByVendorID(): Map<string, MJAIVendorAgreementEntity> { return this.Base.ActiveStandardAgreementByVendorID; }
    public get ActiveAgreementCredentialByCredentialID(): Map<string, MJAIVendorAgreementCredentialEntity> { return this.Base.ActiveAgreementCredentialByCredentialID; }
    public get TermsByAgreementID(): Map<string, MJAIVendorAgreementTermEntity[]> { return this.Base.TermsByAgreementID; }
    public get ModelDevelopersByModelID(): Map<string, MJAIModelVendorEntity[]> { return this.Base.ModelDevelopersByModelID; }
    public get InstanceDefaultPrivacyRequirementID(): string | null { return this.Base.InstanceDefaultPrivacyRequirementID; }
    public GetAgentPrivacyRequirementChain(agentId: string): ReadonlyArray<{ ID: string; Tier: 'BaseAgent' | 'Agent' }> {
        return this.Base.GetAgentPrivacyRequirementChain(agentId);
    }
    public GetPromptByID(promptId: string): MJAIPromptEntityExtended | undefined { return this.Base.GetPromptByID(promptId); }
    public get PrivacyEvaluator(): AIPrivacyPolicyEvaluator { return this.Base.PrivacyEvaluator; }
    public get ClientToolDefinitions(): MJAIClientToolDefinitionEntity[] { return this.Base.ClientToolDefinitions; }
    public get AgentClientTools(): MJAIAgentClientToolEntity[] { return this.Base.AgentClientTools; }
    public GetClientToolsForAgent(agentId: string): MJAIClientToolDefinitionEntity[] { return this.Base.GetClientToolsForAgent(agentId); }
    /** Agent storage-account routing with source tier — see {@link AIEngineBase.ResolveAgentStorageAccount}. */
    public ResolveAgentStorageAccount(
        agent: Parameters<AIEngineBase['ResolveAgentStorageAccount']>[0],
        overrideStorageAccountId?: string | null
    ): AgentStorageAccountResolution {
        return this.Base.ResolveAgentStorageAccount(agent, overrideStorageAccountId);
    }
    /** Agent storage-account routing — see {@link AIEngineBase.ResolveAgentStorageAccountID}. */
    public ResolveAgentStorageAccountID(
        agent: Parameters<AIEngineBase['ResolveAgentStorageAccountID']>[0],
        overrideStorageAccountId?: string | null
    ): string | null {
        return this.Base.ResolveAgentStorageAccountID(agent, overrideStorageAccountId);
    }
    public GetCredentialBindingsForTarget(
        bindingType: 'Vendor' | 'ModelVendor' | 'PromptModel',
        targetId: string
    ): MJAICredentialBindingEntity[] {
        return this.Base.GetCredentialBindingsForTarget(bindingType, targetId);
    }
    public HasCredentialBindings(
        bindingType: 'Vendor' | 'ModelVendor' | 'PromptModel',
        targetId: string
    ): boolean {
        return this.Base.HasCredentialBindings(bindingType, targetId);
    }
    public get ModelTypes(): MJAIModelTypeEntity[] { return this.Base.ModelTypes; }
    public get Prompts(): MJAIPromptEntityExtended[] { return this.Base.Prompts; }
    public get PromptModels(): MJAIPromptModelEntity[] { return this.Base.PromptModels; }
    public get PromptTypes(): MJAIPromptTypeEntity[] { return this.Base.PromptTypes; }
    public get PromptCategories(): MJAIPromptCategoryEntityExtended[] { return this.Base.PromptCategories; }
    public get Models(): MJAIModelEntityExtended[] { return this.Base.Models; }
    public get ArtifactTypes(): MJArtifactTypeEntity[] { return this.Base.ArtifactTypes; }
    public get LanguageModels(): MJAIModelEntityExtended[] { return this.Base.LanguageModels; }
    public get VectorDatabases(): MJVectorDatabaseEntity[] { return this.Base.VectorDatabases; }
    public get VectorIndexes(): MJVectorIndexEntity[] { return this.Base.VectorIndexes; }
    public GetVectorIndexByID(id: string): MJVectorIndexEntity | undefined { return this.Base.GetVectorIndexByID(id); }
    public GetProviderIndexName(vectorIndex: MJVectorIndexEntity): string { return this.Base.GetProviderIndexName(vectorIndex); }
    public get ModelCosts(): MJAIModelCostEntity[] { return this.Base.ModelCosts; }
    public get ModelPriceTypes(): MJAIModelPriceTypeEntity[] { return this.Base.ModelPriceTypes; }
    public get ModelPriceUnitTypes(): MJAIModelPriceUnitTypeEntity[] { return this.Base.ModelPriceUnitTypes; }
    public get Configurations(): MJAIConfigurationEntity[] { return this.Base.Configurations; }
    public get ConfigurationParams(): MJAIConfigurationParamEntity[] { return this.Base.ConfigurationParams; }
    public get AgentDataSources(): MJAIAgentDataSourceEntity[] { return this.Base.AgentDataSources; }
    public get AgentSteps(): MJAIAgentStepEntity[] { return this.Base.AgentSteps; }
    public get AgentStepPaths(): MJAIAgentStepPathEntity[] { return this.Base.AgentStepPaths; }
    public get ModelActions(): MJAIModelActionEntity[] { return this.Base.ModelActions; }
    /** @deprecated Use the new Action system instead */
    public get Actions(): MJAIActionEntity[] { return this.Base.Actions; }
    /** @deprecated Use the new Action system instead */
    public get EntityAIActions(): MJEntityAIActionEntity[] { return this.Base.EntityAIActions; }

    // Modality getters - delegated from AIEngineBase
    public get Modalities(): MJAIModalityEntity[] { return this.Base.Modalities; }
    public get AgentModalities(): MJAIAgentModalityEntity[] { return this.Base.AgentModalities; }
    public get ModelModalities(): MJAIModelModalityEntity[] { return this.Base.ModelModalities; }

    /**
     * Resolves the EFFECTIVE model-catalog configuration for a model, optionally scoped to one of
     * its vendor rows — the `AIModelType < AIModel < AIModelVendor` `ModelConfiguration` cascade.
     * See {@link AIEngineBase.GetEffectiveModelConfiguration} for the merge semantics.
     */
    public GetEffectiveModelConfiguration(modelID: string, vendorModelVendorID?: string): AIModelConfiguration | null {
        return this.Base.GetEffectiveModelConfiguration(modelID, vendorModelVendorID);
    }

    /**
     * Every Platt calibration declared for a decision model. See
     * {@link AIEngineBase.GetDecisionCalibrations}.
     */
    public GetDecisionCalibrations(modelName: string): readonly DecisionCalibrationEntry[] {
        return this.Base.GetDecisionCalibrations(modelName);
    }

    /**
     * The calibration fitted for this use and question on the exact model that answered, or null. See
     * {@link AIEngineBase.FindDecisionCalibration}.
     */
    public FindDecisionCalibration(key: DecisionCalibrationKey, answeredBy: DecisionAnsweringModel): PlattCalibration | null {
        return this.Base.FindDecisionCalibration(key, answeredBy);
    }

    /**
     * A raw probability calibrated for the model that answered, or null. See
     * {@link AIEngineBase.CalibrateDecisionProbability}.
     */
    public CalibrateDecisionProbability(key: DecisionCalibrationKey, probability: number, answeredBy: DecisionAnsweringModel): number | null {
        return this.Base.CalibrateDecisionProbability(key, probability, answeredBy);
    }

    // Modality helper methods - delegated from AIEngineBase
    public GetModalityByName(name: string): MJAIModalityEntity | undefined {
        return this.Base.GetModalityByName(name);
    }
    public GetAgentModalitiesByDirection(agentId: string, direction: 'Input' | 'Output', modelId?: string): MJAIModalityEntity[] {
        return this.Base.GetAgentModalities(agentId, direction, modelId);
    }
    public GetModelModalitiesByDirection(modelId: string, direction: 'Input' | 'Output'): MJAIModalityEntity[] {
        return this.Base.GetModelModalities(modelId, direction);
    }
    public AgentSupportsModality(agentId: string, modalityName: string, direction: 'Input' | 'Output', modelId?: string): boolean {
        return this.Base.AgentSupportsModality(agentId, modalityName, direction, modelId);
    }
    public ModelSupportsModality(modelId: string, modalityName: string, direction: 'Input' | 'Output'): boolean {
        return this.Base.ModelSupportsModality(modelId, modalityName, direction);
    }
    public AgentSupportsAttachments(agentId: string, modelId?: string): boolean {
        return this.Base.AgentSupportsAttachments(agentId, modelId);
    }
    public GetAgentSupportedInputModalities(agentId: string, modelId?: string): string[] {
        return this.Base.GetAgentSupportedInputModalities(agentId, modelId);
    }

    // Persona getters - delegated from AIEngineBase
    public get Personas(): MJAIPersonaEntity[] { return this.Base.Personas; }
    public get PersonaVendors(): MJAIPersonaVendorEntity[] { return this.Base.PersonaVendors; }
    public get ModelPersonas(): MJAIModelPersonaEntity[] { return this.Base.ModelPersonas; }
    public get AgentPersonas(): MJAIAgentPersonaEntity[] { return this.Base.AgentPersonas; }

    // Persona helper methods - delegated from AIEngineBase
    public GetModelPersonas(modelId: string, modalityName = 'Audio', vendorId?: string): ResolvedModelPersona[] {
        return this.Base.GetModelPersonas(modelId, modalityName, vendorId);
    }
    public GetModelPersonaExclusions(modelId: string, modalityName = 'Audio', vendorId?: string): string[] {
        return this.Base.GetModelPersonaExclusions(modelId, modalityName, vendorId);
    }
    public GetAgentPersonas(agentId: string): ResolvedAgentPersona[] {
        return this.Base.GetAgentPersonas(agentId);
    }
    public ResolveAgentPersona(
        agentId: string,
        options?: { modelId?: string; vendorId?: string; modalityName?: string; preferredPersonaId?: string | null }
    ): EffectiveAgentPersona | null {
        return this.Base.ResolveAgentPersona(agentId, options);
    }

    // Prototype inheritance, 2x2 RBAC, and user-scoped resolution delegates from AIEngineBase
    public GetAgentInheritanceChain(agentId: string): MJAIAgentEntityExtended[] {
        return typeof this.Base.GetAgentInheritanceChain === 'function'
            ? this.Base.GetAgentInheritanceChain(agentId)
            : [];
    }
    public GetRootAgent(agentId: string): MJAIAgentEntityExtended | undefined {
        return this.Base.GetRootAgent(agentId);
    }
    public GetEffectiveAgentUserPolicySettingsSchema(
        agentId: string | null | undefined
    ): AgentUserPolicySettingsSchema | null {
        return typeof this.Base.GetEffectiveAgentUserPolicySettingsSchema === 'function'
            ? this.Base.GetEffectiveAgentUserPolicySettingsSchema(agentId)
            : null;
    }
    public ResolveEffectiveAgentProperties(agentOrId: string | MJAIAgentEntityExtended): EffectiveAgentProperties {
        return this.Base.ResolveEffectiveAgentProperties(agentOrId);
    }
    public GetEffectiveAgentPrompts(
        agentId: string,
        status: MJAIAgentPromptEntity['Status'] = 'Active'
    ): MJAIAgentPromptEntity[] {
        return this.Base.GetEffectiveAgentPrompts(agentId, status);
    }
    public GetEffectiveAgentActions(agentId: string): MJAIAgentActionEntity[] {
        return this.Base.GetEffectiveAgentActions(agentId);
    }

    /**
     * Resolves effective `MJAIAgentRelationshipEntity` rows across `BaseAgentID` inheritance.
     */
    public GetEffectiveAgentRelationships(
        agentID: string,
        relationshipStatus?: MJAIAgentRelationshipEntity['Status']
    ): MJAIAgentRelationshipEntity[] {
        return this.Base.GetEffectiveAgentRelationships(agentID, relationshipStatus);
    }
    public GetStackedAdditionalInstructions(agentId: string): StackedAdditionalInstruction[] {
        return this.Base.GetStackedAdditionalInstructions(agentId);
    }
    public CanUserViewAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        return this.Base.CanUserViewAgentSync(agent, user);
    }
    public CanUserRunAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        return this.Base.CanUserRunAgentSync(agent, user);
    }
    public CanUserInstantiateAgentSync(agent: MJAIAgentEntityExtended, user: UserInfo | undefined): boolean {
        return this.Base.CanUserInstantiateAgentSync(agent, user);
    }
    public GetInstantiableAgents(user: UserInfo | undefined): MJAIAgentEntityExtended[] {
        return this.Base.GetInstantiableAgents(user);
    }
    public GetUserDerivedAgents(
        user: UserInfo | undefined,
        rootOrBaseAgentId?: string,
        options?: { includeTemplates?: boolean }
    ): MJAIAgentEntityExtended[] {
        return this.Base.GetUserDerivedAgents(user, rootOrBaseAgentId, options);
    }
    public ResolveAgentForUser(nameOrId: string, user: UserInfo | undefined): MJAIAgentEntityExtended | undefined {
        return this.Base.ResolveAgentForUser(nameOrId, user);
    }
    public ResolvePrimaryUserAgentInstance(rootAgentIdOrName: string, userId: string): MJAIAgentEntityExtended | undefined {
        return this.Base.ResolvePrimaryUserAgentInstance(rootAgentIdOrName, userId);
    }
    public ResolveNearestTemplateFallback(targetAgentIdOrName: string, user: UserInfo | undefined): MJAIAgentEntityExtended | undefined {
        return this.Base.ResolveNearestTemplateFallback(targetAgentIdOrName, user);
    }

    // Delegate AIEngineBase public methods
    public async GetHighestPowerModel(vendorName: string, modelType: string, contextUser?: UserInfo): Promise<MJAIModelEntityExtended | undefined> {
        return this.Base.GetHighestPowerModel(vendorName, modelType, contextUser);
    }
    public async GetHighestPowerLLM(vendorName?: string, contextUser?: UserInfo): Promise<MJAIModelEntityExtended | undefined> {
        return this.Base.GetHighestPowerLLM(vendorName, contextUser);
    }
    public GetActiveModelCost(modelID: string, vendorID: string, processingType: 'Realtime' | 'Batch' = 'Realtime'): MJAIModelCostEntity | null {
        return this.Base.GetActiveModelCost(modelID, vendorID, processingType);
    }
    public GetSubAgents(
        agentID: string,
        status?: MJAIAgentEntityExtended['Status'],
        relationshipStatus?: MJAIAgentRelationshipEntity['Status']
    ): MJAIAgentEntityExtended[] {
        return this.Base.GetSubAgents(agentID, status, relationshipStatus);
    }
    public GetAgentByName(agentName: string): MJAIAgentEntityExtended {
        return this.Base.GetAgentByName(agentName);
    }
    public GetAgentByID(agentId: string): MJAIAgentEntityExtended {
        return this.Base.GetAgentByID(agentId);
    }
    public GetAgentRequestTypeByName(name: string): MJAIAgentRequestTypeEntity | undefined {
        return this.Base.GetAgentRequestTypeByName(name);
    }
    public async ResolveAgentRequestTypeID(typeName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<string | null> {
        return this.Base.ResolveAgentRequestTypeID(typeName, contextUser, provider);
    }
    /** Cached per-user directory of directly discoverable, active agents the user is permitted to run — see {@link AIEngineBase.GetUserRunnableAgentDirectory}. */
    public GetUserRunnableAgentDirectory(user: UserInfo | undefined): UserRunnableAgentSummary[] {
        return this.Base.GetUserRunnableAgentDirectory(user);
    }
    /** Clears the per-user runnable agent directory cache — see {@link AIEngineBase.ClearUserRunnableAgentDirectoryCache}. */
    public ClearUserRunnableAgentDirectoryCache(userId?: string): void {
        this.Base.ClearUserRunnableAgentDirectoryCache(userId);
    }
    public GetAgentConfigurationPresets(agentId: string, activeOnly: boolean = true): MJAIAgentConfigurationEntity[] {
        return this.Base.GetAgentConfigurationPresets(agentId, activeOnly);
    }
    public GetDefaultAgentConfigurationPreset(agentId: string): MJAIAgentConfigurationEntity | undefined {
        return this.Base.GetDefaultAgentConfigurationPreset(agentId);
    }
    public GetAgentConfigurationPresetByName(agentId: string, presetName: string): MJAIAgentConfigurationEntity | undefined {
        return this.Base.GetAgentConfigurationPresetByName(agentId, presetName);
    }
    /**
     * Finds an active configuration preset for `agentId` matching `presetName` by `Name` first,
     * then `DisplayName` (both trimmed and case-insensitive).
     */
    public FindActiveAgentConfigurationPreset(agentId: string, presetName: string): MJAIAgentConfigurationEntity | undefined {
        const target = presetName.trim().toLowerCase();
        if (!target) {
            return undefined;
        }
        const presets = this.GetAgentConfigurationPresets(agentId, true);
        return presets.find((p) => p.Name?.trim().toLowerCase() === target)
            ?? presets.find((p) => p.DisplayName?.trim().toLowerCase() === target);
    }
    public AgenteNoteTypeIDByName(agentNoteTypeName: string): string {
        return this.Base.AgenteNoteTypeIDByName(agentNoteTypeName);
    }
    public GetConfigurationParams(configurationId: string): MJAIConfigurationParamEntity[] {
        return this.Base.GetConfigurationParams(configurationId);
    }
    public GetConfigurationParam(configurationId: string, paramName: string): MJAIConfigurationParamEntity | null {
        return this.Base.GetConfigurationParam(configurationId, paramName);
    }
    /**
     * Returns the inheritance chain for a configuration, starting with the specified
     * configuration and walking up through parent configurations to the root.
     * Delegates to AIEngineBase.GetConfigurationChain.
     *
     * @param configurationId - The ID of the configuration to get the chain for
     * @returns Array of MJAIConfigurationEntity objects representing the inheritance chain
     * @throws Error if a circular reference is detected in the configuration hierarchy
     */
    public GetConfigurationChain(configurationId: string): MJAIConfigurationEntity[] {
        return this.Base.GetConfigurationChain(configurationId);
    }
    /**
     * Returns all configuration parameters for a configuration, including inherited
     * parameters from parent configurations. Child parameters override parent parameters.
     * Delegates to AIEngineBase.GetConfigurationParamsWithInheritance.
     *
     * @param configurationId - The ID of the configuration to get parameters for
     * @returns Array of MJAIConfigurationParamEntity objects, with child overrides applied
     */
    public GetConfigurationParamsWithInheritance(configurationId: string): MJAIConfigurationParamEntity[] {
        return this.Base.GetConfigurationParamsWithInheritance(configurationId);
    }
    /**
     * Resolves the effective ranked vendor preference configuration for `configurationId`
     * across its inheritance chain. Delegates to {@link AIEngineBase.GetVendorPreferenceConfig}.
     */
    public GetVendorPreferenceConfig(configurationId?: string): ResolvedVendorPreferenceConfig | null {
        return this.Base.GetVendorPreferenceConfig(configurationId);
    }
    public GetAgentSteps(agentId: string, status?: string): MJAIAgentStepEntity[] {
        return this.Base.GetAgentSteps(agentId, status);
    }
    public GetAgentStepByID(stepId: string): MJAIAgentStepEntity | null {
        return this.Base.GetAgentStepByID(stepId);
    }
    public GetPathsFromStep(stepId: string): MJAIAgentStepPathEntity[] {
        return this.Base.GetPathsFromStep(stepId);
    }
    public async CheckResultCache(prompt: string): Promise<MJAIResultCacheEntity | null> {
        return this.Base.CheckResultCache(prompt);
    }
    public async CacheResult(model: MJAIModelEntityExtended, prompt: MJAIPromptEntityExtended, promptText: string, resultText: string): Promise<boolean> {
        return this.Base.CacheResult(model, prompt, promptText, resultText);
    }
    public async CanUserViewAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return this.Base.CanUserViewAgent(agentId, user);
    }
    public async CanUserRunAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return this.Base.CanUserRunAgent(agentId, user);
    }
    public async CanUserInstantiateAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return this.Base.CanUserInstantiateAgent(agentId, user);
    }
    public async CanUserEditAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return this.Base.CanUserEditAgent(agentId, user);
    }
    public async CanUserDeleteAgent(agentId: string, user: UserInfo): Promise<boolean> {
        return this.Base.CanUserDeleteAgent(agentId, user);
    }
    public async GetUserAgentPermissions(agentId: string, user: UserInfo): Promise<EffectiveAgentPermissions> {
        return this.Base.GetUserAgentPermissions(agentId, user);
    }
    public async GetAccessibleAgents(user: UserInfo, permission: 'view' | 'run' | 'edit' | 'delete' | 'instantiate'): Promise<MJAIAgentEntityExtended[]> {
        return this.Base.GetAccessibleAgents(user, permission);
    }
    public ClearAgentPermissionsCache(): void {
        return this.Base.ClearAgentPermissionsCache();
    }
    public async RefreshAgentPermissionsCache(agentId: string, user: UserInfo): Promise<void> {
        return this.Base.RefreshAgentPermissionsCache(agentId, user);
    }

    // ========================================================================
    // Server-Only Properties
    // ========================================================================

    /**
     * Get all available actions loaded from the database.
     * Loaded during Config() - will be empty before AIEngine.Config() completes.
     * NOTE: This returns MJActionEntity (MJ Action system), not the deprecated MJAIActionEntity.
     * For deprecated AI Actions, see the inherited Actions property.
     */
    public get SystemActions(): MJActionEntity[] {
        return this._actions;
    }

    // ========================================================================
    // Config - Main Entry Point
    // ========================================================================

    /**
     * Configures the AIEngine by first ensuring AIEngineBase is configured,
     * then loading server-specific capabilities (embeddings, actions, etc.).
     *
     * This method is safe to call from multiple places concurrently: callers share the load that
     * is running, except that a `forceRefresh` call gets one more load after it (see SharedLoad).
     *
     * @param forceRefresh - If true, forces a full reload even if already loaded
     * @param contextUser - User context for server-side operations (required)
     * @param provider - Optional metadata provider override
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        // Require both server-side and base metadata to be loaded before short-circuiting so a
        // partial AIEngineBase load failure (where Base.Loaded remains false) retries on next call.
        if (this.Loaded && !forceRefresh) {
            return;
        }
        return this._load.Run(forceRefresh === true, () => this.innerLoad(forceRefresh, contextUser, provider));
    }

    /**
     * Ensures AIEngine is fully loaded (both base metadata and server-specific
     * capabilities like vector services) before the caller reads engine state.
     * Idempotent: if already loaded, returns immediately. If a load is in flight
     * (e.g. the deferred startup or another consumer triggered it), returns the
     * same in-progress promise.
     *
     * Mirrors BaseEngine.EnsureLoaded — added here because AIEngine extends
     * BaseSingleton (not BaseEngine) and has its own load orchestration to
     * cover server-specific setup (`RefreshServerSpecificMetadata`).
     *
     * Use at any consumption point that touches AIEngine state, especially
     * given AIEngineBase is registered as deferred at startup.
     */
    public async EnsureLoaded(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (this.Loaded) return;
        await this.Config(false, contextUser, provider);
    }

    /**
     * Internal loading logic - separated for clean promise management
     */
    private async innerLoad(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        try {
            this._contextUser = contextUser;

            // First, ensure AIEngineBase is configured
            // This is where all the metadata loading happens - we share that data
            await AIEngineBase.Instance.Config(forceRefresh ?? false, contextUser, provider);

            // Register direct-endpoint privacy evaluator for L0 callers (e.g., OpenAISipBridge)
            RegisterAIPrivacyDirectEvaluator(async (request: DirectEndpointPrivacyRequest) => {
                await this.AssertPrivacyCompliance({
                    ModelID: request.ModelID,
                    VendorID: request.VendorID,
                    ModelVendorID: request.ModelVendorID,
                    DriverClass: request.DriverClass ?? '',
                    AgentId: request.AgentId ?? null,
                    CredentialID: request.CredentialID ?? null,
                    CredentialSource: (request.CredentialSource as PrivacyCredentialSource) ?? 'Environment',
                    HasVendorAddOnFeatures: request.HasVendorAddOnFeatures,
                    Subsystem: request.Subsystem,
                    ContextUser: this._contextUser,
                });
            });

            // Now load server-specific capabilities
            await this.RefreshServerSpecificMetadata(contextUser);

            // Agent/action metadata may have changed on reload — drop the agent base-catalog cache.
            this.ClearAgentBaseCatalogCache();

            this._loaded = this.Base.Loaded;
        } catch (error) {
            LogError(error);
            throw error;
        }
    }

    /**
     * Refreshes the server metadata including active actions. 
     * Refreshes the embeddings in the engine's vector service for  
     *  - Agents (dynamic recalc of embeddings)
     *  - Actions (dynamic recalc of embeddings)
     *  - Notes (parsed from DB)
     *  - Examples (parsed from DB)
     * 
     * If you only need to refresh specific elements noted above, call the individual methods:
     *  - RefreshActions (refreshes just the server side action metadata - e.g. 'Active' Actions)
     *  - RefreshNoteEmbeddings
     *  - RefreshExampleEmbeddings
     */
    public async RefreshServerSpecificMetadata(contextUser?: UserInfo): Promise<void> {
        // Load actions from the Action system
        await this.RefreshActions(contextUser);

        // Embedding generation is deferred to first use (FindSimilar* calls).
        // This avoids loading the ~50MB local embedding model during Config(),
        // which is expensive in short-lived CLI processes that never need search.
        this._embeddingsGenerated = false;
    }

    /**
     * Ensures local note/example embeddings are generated, loading the model if needed.
     * Called lazily from the FindSimilar*Notes / *Examples methods on first use.
     */
    private _embeddingsPromise: Promise<void> | null = null;

    private async ensureEmbeddingsGenerated(): Promise<void> {
        if (this._embeddingsGenerated) return;
        if (!this._embeddingsPromise) {
            this._embeddingsPromise = (async () => {
                try {
                    await Promise.all([
                        this.RefreshNoteEmbeddings(this._contextUser),
                        this.RefreshExampleEmbeddings(this._contextUser)
                    ]);
                    this._embeddingsGenerated = true;
                } finally {
                    // Always clear the in-flight promise so the next caller can retry
                    // after a transient failure (e.g., model download flake). Without
                    // this, a single failed load would poison every subsequent
                    // FindSimilar* call for the lifetime of the process.
                    this._embeddingsPromise = null;
                }
            })();
        }
        await this._embeddingsPromise;
    }

    // ========================================================================
    // Embedding Generation Methods
    // ========================================================================

    /**
     * Force regeneration of all embeddings for agents and actions.
     *
     * Use this method when:
     * - Switching to a different embedding model
     * - Agent or Action descriptions have been significantly updated
     * - You want to ensure embeddings are up-to-date after bulk changes
     * - Troubleshooting embedding-related issues
     *
     * Note: This is an expensive operation and should not be called frequently.
     * Normal auto-refresh operations will NOT regenerate embeddings to avoid performance issues.
     *
     * @param contextUser - User context for database operations (required on server-side)
     */
    public async RegenerateEmbeddings(contextUser?: UserInfo): Promise<void> {
        try {
            // Clear the local-embedding state and force a fresh rebuild of the
            // note/example vector pools on next access.
            this._embeddingsGenerated = false;
            this._noteVectorService = null;
            this._exampleVectorService = null;

            await this.RefreshNoteEmbeddings(contextUser);
            await this.RefreshExampleEmbeddings(contextUser);
            this._embeddingsGenerated = true;

        } catch (error) {
            LogError('AIEngine: Failed to regenerate embeddings', undefined, error instanceof Error ? error : undefined);
            throw error;
        }
    }

    /**
     * Loads Active actions from the base engine (contained within this class). Does **not** refresh from the database, simply
     * pulls the latest `Active` actions from the base class into its server side only array.
     */
    public async RefreshActions(contextUser?: UserInfo): Promise<void> {
        try {
            // Reuse action metadata already cached by ANY loaded engine before
            // loading our own copy. ActionEngineBase and ActionEngineServer are
            // SEPARATE singletons that each cache the identical unfiltered
            // 'MJ: Actions' set; on the server, server-side callers prime
            // ActionEngineServer while this method historically loaded
            // ActionEngineBase — issuing a second, redundant RunViews batch
            // (flagged by the duplicate-RunView telemetry). The registry returns
            // whichever sibling already holds the full set, so we only pay for a
            // load when nothing has it yet. See guides/CACHING_AND_PUBSUB_GUIDE.md
            // "Check the Registry Before You Query".
            let allActions = BaseEngineRegistry.Instance.TryGetCachedRecords<MJActionEntity>('MJ: Actions', { unfilteredOnly: true });
            if (!allActions) {
                await ActionEngineBase.Instance.Config(false, contextUser);
                allActions = ActionEngineBase.Instance.Actions;
            }
            const actions = allActions.filter(a => a.Status === 'Active');

            if (actions && actions.length > 0) {
                this._actions = actions;
            } else {
                LogError('AIEngine: No active actions found during load');
                this._actions = [];
            }

        } catch (error) {
            LogError(`AIEngine: Error loading actions: ${error instanceof Error ? error.message : String(error)}`);
            this._actions = [];
        }
    }

    /**
     * Refresh the vector service with the latest persisted vectors that are stored in the Agent Notes
     * table. This does **not** calculate embeddings, that is done by the AI Agent Note sub-class upon save
     * as needed. This method simply reads the stored vectors — the binary `EmbeddingVectorBinary` column when
     * it holds a valid vector, else the JSON `EmbeddingVector` column (see `ReadStoredVector`) — and loads them
     * into the vector service. Notes with neither are skipped.
     */
    public async RefreshNoteEmbeddings(contextUser?: UserInfo): Promise<void> {
        try {
            const notes = this.WithDefaultEmbeddingModel(this.AgentNotes.filter(n => IsInjectableNoteStatus(n.Status)), 'agent note(s)');
            const entries = this.toVectorEntries(notes, note => note.EmbeddingVectorBinary, note => note.EmbeddingVector,
                note => this.packageNoteMetadata(note));

            // float32: embeddings are float32 at the source, and it halves the pool's memory
            this._noteVectorService = new SimpleVectorService({ Precision: 'float32' });
            this._noteVectorService.LoadVectors(entries);
        } catch (error) {
            LogError(`AIEngine: Failed to load note embeddings: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Takes in a note and packages up the metadata for the vector service
     * @param note 
     */
    protected packageNoteMetadata(note: MJAIAgentNoteEntity): NoteEmbeddingMetadata {
        return {
            id: note.ID,
            agentId: note.AgentID,
            userId: note.UserID,
            companyId: note.CompanyID,
            type: note.Type,
            noteText: note.Note!,
            noteEntity: note
        }
    }

    /**
     * Updates the vector service to the latest vector containd within the specified agent note that is passed in
     * @param note
     */
    public AddOrUpdateSingleNoteEmbedding(note: MJAIAgentNoteEntity) {
        if (this._noteVectorService) {
            // A vector from another model can't share this index (see WithDefaultEmbeddingModel)
            const vector = this.IsDefaultLocalEmbeddingModel(note.EmbeddingModelID)
                ? ReadStoredVector(note.EmbeddingVectorBinary, note.EmbeddingVector)
                : null;
            if (vector) this._noteVectorService.AddOrUpdateVector(note.ID, vector, this.packageNoteMetadata(note));
            else this._noteVectorService.RemoveVector(note.ID); // no usable vector — never keep a stale one
        }
        else {
            throw new Error('note vector service not initialized, error state')
        }
    }

    /**
     * Drops a note from the in-memory vector service. Called by the server-side entity
     * subclass when a note is saved with a non-Active Status or is deleted, so subsequent
     * FindSimilarAgentNotes calls cannot return it. Silently no-ops if the vector service
     * isn't initialized yet (e.g., during early startup before Config has run).
     * @param noteId
     */
    public RemoveSingleNoteEmbedding(noteId: string): void {
        this._noteVectorService?.RemoveVector(noteId);
    }

    /**
     * Takes in an example and packages up the metadata for the vector service
     * @param example
     */
    protected packageExampleMetadata(example: MJAIAgentExampleEntity): ExampleEmbeddingMetadata {
        return {
            id: example.ID,
            agentId: example.AgentID,
            userId: example.UserID,
            companyId: example.CompanyID,
            type: example.Type,
            exampleInput: example.ExampleInput,
            exampleOutput: example.ExampleOutput,
            successScore: example.SuccessScore,
            exampleEntity: example
        }
    }

    /**
     * Updates the vector service to the latest vector contained within the specified agent example that is passed in
     * @param example
     */
    public AddOrUpdateSingleExampleEmbedding(example: MJAIAgentExampleEntity) {
        if (this._exampleVectorService) {
            // A vector from another model can't share this index (see WithDefaultEmbeddingModel)
            const vector = this.IsDefaultLocalEmbeddingModel(example.EmbeddingModelID)
                ? ReadStoredVector(example.EmbeddingVectorBinary, example.EmbeddingVector)
                : null;
            if (vector) this._exampleVectorService.AddOrUpdateVector(example.ID, vector, this.packageExampleMetadata(example));
            else this._exampleVectorService.RemoveVector(example.ID); // no usable vector — never keep a stale one
        }
        else {
            throw new Error('example vector service not initialized, error state')
        }
    }

    /**
     * Drops an example from the in-memory vector service. Called by the server-side entity
     * subclass when an example is saved with a non-Active Status or is deleted, so subsequent
     * FindSimilarAgentExamples calls cannot return it. Silently no-ops if the vector service
     * isn't initialized yet (e.g., during early startup before Config has run).
     * @param exampleId
     */
    public RemoveSingleExampleEmbedding(exampleId: string): void {
        this._exampleVectorService?.RemoveVector(exampleId);
    }

    /**
     * Refresh the vector service with the latest persisted vectors that are stored in the Agent Examples
     * table. This does **not** calculate embeddings, that is done by the AI Agent Example sub-class upon save
     * as needed. This method simply reads the stored vectors — binary `EmbeddingVectorBinary` first, JSON
     * `EmbeddingVector` as the fallback (see `ReadStoredVector`) — and loads them into the vector service.
     */
    public async RefreshExampleEmbeddings(contextUser?: UserInfo): Promise<void> {
        try {
            const examples = this.WithDefaultEmbeddingModel(this.AgentExamples.filter(e => e.Status === 'Active'), 'agent example(s)');
            const entries = this.toVectorEntries(examples, example => example.EmbeddingVectorBinary, example => example.EmbeddingVector,
                example => this.packageExampleMetadata(example));

            this._exampleVectorService = new SimpleVectorService({ Precision: 'float32' });
            this._exampleVectorService.LoadVectors(entries);
        } catch (error) {
            LogError(`AIEngine: Failed to load example embeddings: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
 
    /**
     * Turns records that persist an embedding into vector-service entries, reading each record's vector with
     * {@link ReadStoredVector} (binary column first, JSON column as the fallback). Records with no usable
     * vector are skipped, so one corrupt or not-yet-embedded row never fails the whole load.
     * @param records - The records to index
     * @param binaryOf - Reads a record's binary (base64 float32) vector column
     * @param jsonOf - Reads a record's JSON vector column
     * @param metadataOf - Builds the metadata stored alongside the vector
     */
    protected toVectorEntries<TRecord extends { ID: string }, TMetadata>(
        records: TRecord[],
        binaryOf: (record: TRecord) => string | null,
        jsonOf: (record: TRecord) => string | null,
        metadataOf: (record: TRecord) => TMetadata,
    ): Array<VectorInputEntry<TMetadata>> {
        const entries: Array<VectorInputEntry<TMetadata>> = [];
        for (const record of records) {
            const vector = ReadStoredVector(binaryOf(record), jsonOf(record));
            if (vector) entries.push({ key: record.ID, vector, metadata: metadataOf(record) });
        }
        return entries;
    }

    /**
     * Whether a stored vector's `EmbeddingModelID` is the {@link DefaultLocalEmbeddingModel}, i.e.
     * whether it can be compared with vectors the platform embeds now.
     */
    public IsDefaultLocalEmbeddingModel(embeddingModelID: string | null | undefined): boolean {
        const model = this.DefaultLocalEmbeddingModel;
        return model != null && UUIDsEqual(embeddingModelID, model.ID);
    }

    /** Stored-vector columns shared by agent notes and examples. */
    private static hasStoredVector(record: { EmbeddingVector: string | null; EmbeddingVectorBinary: string | null }): boolean {
        return record.EmbeddingVector != null || record.EmbeddingVectorBinary != null;
    }

    /**
     * Keeps the records whose stored vector came from the default local embedding model, so one
     * in-memory index never mixes models: mixed dimensions make the vector service throw, and
     * same-size vectors from another model rank nonsense. Logs one warning with the number of
     * records left out until they are re-embedded. Every index of locally embedded rows loads
     * through this (agent notes and examples here, queries in `QueryEngineServer`).
     * @param label what the records are, for the warning (e.g. `'agent note(s)'`)
     */
    public WithDefaultEmbeddingModel<TRecord extends { EmbeddingModelID: string | null; EmbeddingVector: string | null; EmbeddingVectorBinary: string | null }>(
        records: TRecord[],
        label: string
    ): TRecord[] {
        const model = this.DefaultLocalEmbeddingModel; // resolved once, not per row
        const embedded = records.filter(r => AIEngine.hasStoredVector(r));
        const matching = embedded.filter(r => model != null && UUIDsEqual(r.EmbeddingModelID, model.ID));
        const stale = embedded.length - matching.length;
        if (stale > 0) {
            LogWarning(`AIEngine: left out ${stale} ${label} embedded with a model other than the default local embedding model ` +
                `(${model?.Name ?? 'none'}), or with no recorded model; run the "Re-embed Local Vectors" action to include them.`);
        }
        return matching;
    }

    // ========================================================================
    // LLM Utility Methods
    // ========================================================================

    /**
     * Prepares standard chat parameters with system and user messages.
     *
     * @param userPrompt The user message/query to send to the model
     * @param systemPrompt Optional system prompt to set context/persona for the model
     * @returns Array of properly formatted chat messages
     */
    public PrepareChatMessages(userPrompt: string, systemPrompt?: string): ChatMessage[] {
        const messages: ChatMessage[] = [];
        if (systemPrompt && systemPrompt.length > 0) {
            messages.push({ role: ChatMessageRole.system, content: systemPrompt });
        }
        messages.push({ role: ChatMessageRole.user, content: userPrompt });
        return messages;
    }

    /**
     * Prepares an LLM model instance with the appropriate parameters.
     * This method handles common tasks needed before calling an LLM:
     * - Loading AI metadata if needed
     * - Selecting the appropriate model (user-provided or highest power)
     * - Getting the correct API key
     * - Creating the LLM instance
     *
     * @param contextUser The user context for authentication and permissions
     * @param model Optional specific model to use, otherwise uses highest power LLM
     * @param apiKey Optional API key to use with the model
     * @returns Object containing the prepared model instance and model information
     */
    public async PrepareLLMInstance(
        contextUser: UserInfo,
        model?: MJAIModelEntityExtended,
        apiKey?: string,
        privacyOptions?: {
            privacyRequirementId?: string | null;
            configurationId?: string | null;
            agentId?: string | null;
            credentialId?: string | null;
            hasVendorAddOnFeatures?: boolean;
        }
    ): Promise<{
        modelInstance: BaseLLM,
        modelToUse: MJAIModelEntityExtended
    }> {
        await AIEngine.Instance.Config(false, contextUser);
        const modelToUse = model ?? await this.GetHighestPowerLLM(undefined, contextUser);
        if (!modelToUse) {
            throw new Error('No active LLM model found. Ensure AI Models are configured and the user has read permissions on MJ: AI Models.');
        }
        const modelVendor = this.findPrimaryInferenceVendorRow(modelToUse);
        const openAICompatibleConfig = this.GetEffectiveModelConfiguration(modelToUse.ID, modelVendor?.ID)?.LLM?.OpenAICompatible ?? undefined;

        const resolvedCred: ResolvedEngineModelCredential | undefined = apiKey
            ? {
                Value: apiKey,
                CredentialID: privacyOptions?.credentialId ?? undefined,
                Source: privacyOptions?.credentialId ? 'PerRequest' : 'RuntimeKey',
            }
            : await this.ResolveModelCredential(modelToUse, contextUser, modelVendor, openAICompatibleConfig?.APIKeyEnvSuffix);

        const apiKeyToUse = resolvedCred?.Value;
        if (apiKey && privacyOptions?.credentialId) {
            await this.VerifyCallerCredentialClaim(apiKey, privacyOptions.credentialId, contextUser);
        }
        const { requirement, evaluation } = await this.AssertPrivacyCompliance({
            Model: modelToUse,
            ModelVendor: modelVendor,
            DriverClass: modelToUse.DriverClass,
            CredentialID: resolvedCred?.CredentialID ?? null,
            CredentialSource: resolvedCred?.Source ?? 'Keyless',
            PrivacyRequirementId: privacyOptions?.privacyRequirementId,
            ConfigurationId: privacyOptions?.configurationId,
            AgentId: privacyOptions?.agentId,
            HasVendorAddOnFeatures: privacyOptions?.hasVendorAddOnFeatures,
            Subsystem: 'AIEngine.PrepareLLMInstance',
            ContextUser: contextUser,
        });

        const requirementIds = requirement?.SourceRequirements.map((r) => r.ID);
        const expiresAtMs = this.PrivacyEvaluator.ComputeTermsExpiryMs(evaluation?.ResolvedTerms);
        const modelInstance = RunWithAuthorizedPrivacyDriver(
            requirementIds,
            () => CreateRegisteredLLMInstance(modelToUse.DriverClass, apiKeyToUse, openAICompatibleConfig),
            expiresAtMs
        );

        return { modelInstance, modelToUse };
    }

    /**
     * Resolves an API key for a model using the platform's `MJ: Credentials` hierarchy first
     * (`ModelVendor` bindings → `Vendor` bindings → vendor default credential), then falling back
     * to `GetAIAPIKey`. For `OpenAICompatibleLLM`, the environment fallback keys off
     * `apiKeyEnvSuffix` and fails closed when absent (never falling back to `OpenAILLM`).
     */
    public async ResolveModelAPIKey(
        model: MJAIModelEntityExtended,
        contextUser?: UserInfo,
        modelVendor?: MJAIModelVendorEntity,
        apiKeyEnvSuffix?: string | null
    ): Promise<string | undefined> {
        const resolved = await this.ResolveModelCredential(model, contextUser, modelVendor, apiKeyEnvSuffix);
        return resolved?.Value;
    }

    /**
     * Identity-preserving twin of {@link ResolveModelAPIKey}. Returns the decrypted credential
     * value alongside its `CredentialID`, `CredentialName`, and `Source` so privacy policy
     * evaluation and audit logging know the exact credential behind the call.
     */
    public async ResolveModelCredential(
        model: MJAIModelEntityExtended,
        contextUser?: UserInfo,
        modelVendor?: MJAIModelVendorEntity,
        apiKeyEnvSuffix?: string | null
    ): Promise<ResolvedEngineModelCredential | undefined> {
        const resolvedVendor = modelVendor ?? this.findPrimaryInferenceVendorRow(model);
        const platformCredential = await this.resolvePlatformCredentialForModel(resolvedVendor, contextUser);
        if (platformCredential) {
            return platformCredential;
        }

        if (model.DriverClass === 'OpenAICompatibleLLM') {
            const suffix = apiKeyEnvSuffix?.trim();
            const envVal = suffix ? GetAIAPIKey(suffix) : undefined;
            return envVal ? { Value: envVal, Source: 'Environment' } : undefined;
        }

        const envVal = GetAIAPIKey(model.DriverClass);
        return envVal ? { Value: envVal, Source: 'Environment' } : undefined;
    }

    /**
     * Evaluates AI vendor agreement privacy compliance for any direct/non-`BaseModelRunner` AI
     * call path (including active `AsyncLocalStorage` privacy scope + instance default + optional
     * configuration/agent/call requirement). Emits an `MJ: Audit Logs` entry whenever a privacy
     * requirement is active (allowed or refused), and throws {@link AIPrivacyViolationError} on refusal.
     */
    public async AssertPrivacyCompliance(
        options: Omit<GovernedAIDriverOptions, 'BaseClass' | 'ExtraConstructorArgs' | 'APIKey' | 'OpenAICompatibleConfig'>
    ): Promise<{
        requirement: EffectivePrivacyRequirement | null;
        evaluation: CandidatePrivacyEvaluation | null;
        auditSnapshot: PrivacyEvaluationAuditSnapshot | null;
    }> {
        const evaluator = this.PrivacyEvaluator;
        if (!evaluator) {
            return { requirement: null, evaluation: null, auditSnapshot: null };
        }

        const activeScope = GetActiveAIPrivacyScope();
        const inheritedIds: string[] = [
            ...(activeScope?.RequirementIDs ?? []),
            ...(options.InheritedRequirementIds ?? []),
        ];

        const requirement = evaluator.ResolveEffectiveRequirement({
            ConfigurationId: options.ConfigurationId ?? activeScope?.ConfigurationId ?? null,
            AgentId: options.AgentId ?? null,
            InheritedRequirementIds: inheritedIds,
            RunPrivacyRequirementId: options.PrivacyRequirementId ?? null,
        });

        if (!requirement) {
            return { requirement: null, evaluation: null, auditSnapshot: null };
        }

        const model = options.Model ?? (options.ModelID ? this.ModelsByID.get(NormalizeUUID(options.ModelID)) : undefined);
        const modelVendor =
            options.ModelVendor ??
            (options.ModelVendorID ? this.ModelVendors.find((mv) => UUIDsEqual(mv.ID, options.ModelVendorID)) : undefined) ??
            (model ? this.findPrimaryInferenceVendorRow(model) : undefined) ??
            (options.DriverClass
                ? this.ModelVendors.find(
                      (mv) => mv.DriverClass === options.DriverClass && this.IsInferenceProvider(mv) && mv.Status === 'Active'
                  )
                : undefined);

        const resolvedModelId = options.ModelID ?? model?.ID ?? modelVendor?.ModelID ?? '';
        const resolvedVendorId = options.VendorID ?? modelVendor?.VendorID ?? null;

        const target: PrivacyCandidateTarget = {
            ModelID: resolvedModelId,
            ModelName: model?.Name,
            VendorID: resolvedVendorId,
            ModelVendorID: modelVendor?.ID ?? options.ModelVendorID ?? null,
            ModelVendor: modelVendor ?? null,
            DriverClass: options.DriverClass,
            CredentialID: options.CredentialID ?? null,
            CredentialSource: options.CredentialSource ?? (options.CredentialID ? 'PerRequest' : 'Environment'),
            HasVendorAddOnFeatures: options.HasVendorAddOnFeatures,
        };

        const evaluation = this.PrivacyEvaluator.EvaluateCandidate(target, requirement);
        const auditSnapshot = this.PrivacyEvaluator.BuildAuditSnapshot(requirement, evaluation);

        if (evaluation.ResolvedTerms.StalenessWarnings.length > 0) {
            for (const warn of evaluation.ResolvedTerms.StalenessWarnings) {
                LogWarning(`[AI Privacy] ${options.Subsystem ?? options.DriverClass}: ${warn}`);
            }
        }

        await this.RecordNonPromptPrivacyAuditLog(
            options.Subsystem ?? options.DriverClass,
            auditSnapshot,
            options.ContextUser ?? this._contextUser
        );

        if (!evaluation.Allowed) {
            throw new AIPrivacyViolationError(requirement, [evaluation], options.Subsystem);
        }

        return { requirement, evaluation, auditSnapshot };
    }

    /**
     * Unified governed driver factory for all non-`BaseModelRunner` AI call paths (direct LLM,
     * embeddings, rerankers, image, audio, video, vector sync, etc.). Resolves credential identity,
     * enforces active privacy requirements via {@link AssertPrivacyCompliance}, emits an audit log
     * when a requirement is active, and stamps the created driver under the L0 privacy guard.
     */
    public async CreateGovernedAIDriver<T extends BaseModel = BaseModel>(
        options: GovernedAIDriverOptions
    ): Promise<{
        driver: T;
        credentialId: string | null;
        requirement: EffectivePrivacyRequirement | null;
        evaluation: CandidatePrivacyEvaluation | null;
        auditSnapshot: PrivacyEvaluationAuditSnapshot | null;
    }> {
        const model = options.Model ?? (options.ModelID ? this.ModelsByID.get(NormalizeUUID(options.ModelID)) : undefined);
        const modelVendor =
            options.ModelVendor ??
            (options.ModelVendorID ? this.ModelVendors.find((mv) => UUIDsEqual(mv.ID, options.ModelVendorID)) : undefined) ??
            (model ? this.findPrimaryInferenceVendorRow(model) : undefined);

        let effectiveKey = options.APIKey;
        let credentialId: string | null = options.CredentialID ?? null;
        let credentialSource: PrivacyCredentialSource =
            options.CredentialSource ?? (credentialId ? 'PerRequest' : options.APIKey ? 'RuntimeKey' : 'Environment');

        if (!effectiveKey && credentialId) {
            // Caller passed a CredentialID without a raw key: resolve that exact MJ Credential directly
            // so the resolved secret and CredentialID are guaranteed to match (P1-5).
            await CredentialEngine.Instance.Config(false, options.ContextUser ?? this._contextUser);
            const cred = CredentialEngine.Instance.getCredentialById?.(credentialId);
            if (!cred || !cred.IsActive) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `Requested CredentialID '${credentialId}' was not found or is inactive`
                );
            }
            const resolved = await CredentialEngine.Instance.getCredential(cred.Name, {
                contextUser: options.ContextUser ?? this._contextUser,
                subsystem: options.Subsystem || 'AIEngine.CreateGovernedAIDriver',
            });
            effectiveKey = resolved?.values ? FormatCredentialValuesForAIDriver(resolved.values) : undefined;
            if (!effectiveKey) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `Requested MJ Credential '${cred.Name}' (${credentialId}) could not be decrypted`
                );
            }
            credentialSource = 'PerRequest';
        } else if (!effectiveKey && model) {
            const resolved = await this.ResolveModelCredential(
                model,
                options.ContextUser ?? this._contextUser,
                modelVendor,
                options.OpenAICompatibleConfig?.APIKeyEnvSuffix
            );
            if (resolved) {
                effectiveKey = resolved.Value;
                credentialId = resolved.CredentialID ?? null;
                credentialSource = resolved.Source;
            } else {
                credentialId = null;
                credentialSource = 'Keyless';
            }
        } else if (!effectiveKey && options.DriverClass) {
            effectiveKey = GetAIAPIKey(options.DriverClass);
            credentialId = null;
            credentialSource = effectiveKey ? 'Environment' : 'Keyless';
        }

        if (options.APIKey && credentialId) {
            await this.VerifyCallerCredentialClaim(options.APIKey, credentialId, options.ContextUser ?? this._contextUser);
        }

        const { requirement, evaluation, auditSnapshot } = await this.AssertPrivacyCompliance({
            ...options,
            Model: model,
            ModelVendor: modelVendor,
            CredentialID: credentialId,
            CredentialSource: credentialSource,
        });

        const requirementIds = requirement?.SourceRequirements.map((r) => r.ID);
        const expiresAtMs = this.PrivacyEvaluator.ComputeTermsExpiryMs(evaluation?.ResolvedTerms);
        const baseClass = options.BaseClass ?? BaseModel;
        const extraArgs = options.ExtraConstructorArgs ?? [];

        const driver = RunWithAuthorizedPrivacyDriver(
            requirementIds,
            () => {
                if (baseClass === BaseLLM || options.OpenAICompatibleConfig) {
                    return CreateRegisteredLLMInstance(
                        options.DriverClass,
                        effectiveKey,
                        options.OpenAICompatibleConfig
                    ) as unknown as T;
                }
                const created = MJGlobal.Instance.ClassFactory.CreateInstance<T>(
                    baseClass,
                    options.DriverClass,
                    effectiveKey,
                    ...extraArgs
                );
                if (!created) {
                    throw new Error(`AIEngine.CreateGovernedAIDriver: Failed to instantiate driver '${options.DriverClass}'.`);
                }
                return created;
            },
            expiresAtMs
        );

        return { driver, credentialId, requirement, evaluation, auditSnapshot };
    }

    /**
     * Verifies that a caller-supplied raw `APIKey` genuinely matches the decrypted secret of the
     * claimed `MJ: Credentials` record (`CredentialID`) before trusting that credential's agreement
     * for privacy evaluation (prevents credential-ID spoofing). Matches ONLY against the formatted
     * driver credential or secret-named fields (never non-secret metadata fields like region/orgId).
     */
    public async VerifyCallerCredentialClaim(
        rawApiKey: string,
        claimedCredentialId: string,
        contextUser?: UserInfo
    ): Promise<void> {
        const SECRET_KEY_PATTERN = /(key|secret|token|password|credential|auth)/i;
        try {
            await CredentialEngine.Instance.Config(false, contextUser);
            const cred = CredentialEngine.Instance.getCredentialById?.(claimedCredentialId);
            if (!cred || !cred.IsActive) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `Claimed CredentialID '${claimedCredentialId}' was not found or is inactive`
                );
            }
            const resolved = await CredentialEngine.Instance.getCredential(cred.Name, {
                contextUser,
                subsystem: 'AIPrivacyVerification',
            });
            const formatted = resolved?.values ? FormatCredentialValuesForAIDriver(resolved.values) : '';
            const rawMatches =
                (formatted.length > 0 && formatted === rawApiKey) ||
                Object.entries(resolved?.values ?? {}).some(
                    ([k, v]) => SECRET_KEY_PATTERN.test(k) && typeof v === 'string' && v.length > 0 && v === rawApiKey
                );
            if (!rawMatches) {
                throw new AIPrivacyViolationError(
                    null,
                    [],
                    `Supplied raw API key does not match stored MJ Credential '${cred.Name}' (${claimedCredentialId}); refusing unverified credential identity`
                );
            }
        } catch (err) {
            if (err instanceof AIPrivacyViolationError) {
                throw err;
            }
            throw new AIPrivacyViolationError(
                null,
                [],
                `Unable to verify claimed CredentialID '${claimedCredentialId}' against supplied raw API key: ${err instanceof Error ? err.message : String(err)}`
            );
        }
    }

    /**
     * Writes a lightweight `MJ: Audit Logs` record for non-prompt AI calls evaluated under an
     * active privacy requirement. Logs errors visibly via `LogError` without masking a privacy refusal.
     */
    public async RecordNonPromptPrivacyAuditLog(
        subsystem: string,
        snapshot: PrivacyEvaluationAuditSnapshot,
        contextUser?: UserInfo
    ): Promise<void> {
        try {
            const effectiveUser = contextUser ?? this._contextUser;
            const md = this.Base.ProviderToUse ?? new Metadata();
            const auditLogTypes = md.AuditLogTypes ?? [];
            const logType =
                auditLogTypes.find((t) => t.Name === 'Authorization Check') ??
                auditLogTypes.find((t) => t.Name === 'Credential Access') ??
                auditLogTypes[0];
            if (!logType || !effectiveUser) {
                return;
            }
            const auditLog = await md.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', effectiveUser);
            if (!auditLog) {
                return;
            }
            auditLog.AuditLogTypeID = logType.ID;
            auditLog.UserID = effectiveUser.ID;
            auditLog.Status = snapshot.Allowed ? 'Success' : 'Failed';
            auditLog.Description = snapshot.Allowed
                ? `AI privacy check passed (${subsystem}): ${snapshot.Endpoint.ModelName} via ${snapshot.Endpoint.VendorName} under "${snapshot.RequirementDisplayName}"`
                : `AI privacy check refused (${subsystem}): ${snapshot.Endpoint.ModelName} via ${snapshot.Endpoint.VendorName} under "${snapshot.RequirementDisplayName}"`;
            auditLog.Details = JSON.stringify(snapshot);
            const saved = await auditLog.Save();
            if (!saved) {
                LogError(`AIEngine.RecordNonPromptPrivacyAuditLog: Failed to save audit log for ${subsystem}: ${auditLog.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } catch (err) {
            LogError(`AIEngine.RecordNonPromptPrivacyAuditLog: Error writing audit log for ${subsystem}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private findPrimaryInferenceVendorRow(model: MJAIModelEntityExtended): MJAIModelVendorEntity | undefined {
        const rows = (model.ModelVendors ?? []).filter(
            mv => mv.DriverClass === model.DriverClass && mv.APIName === model.APIName
        );
        return rows.find(mv => this.IsInferenceProvider(mv)) ?? rows[0];
    }

    private async resolvePlatformCredentialForModel(
        modelVendor: MJAIModelVendorEntity | undefined,
        contextUser?: UserInfo
    ): Promise<ResolvedEngineModelCredential | undefined> {
        if (!modelVendor) {
            return undefined;
        }
        try {
            await CredentialEngine.Instance.Config(false, contextUser);

            const mvBindings = this.GetCredentialBindingsForTarget('ModelVendor', modelVendor.ID);
            const mvResolved = await this.tryResolveCredentialBindings(mvBindings, 'ModelVendorBinding', contextUser);
            if (mvResolved) {
                return mvResolved;
            }

            if (modelVendor.VendorID) {
                const vendorBindings = this.GetCredentialBindingsForTarget('Vendor', modelVendor.VendorID);
                const vendorResolved = await this.tryResolveCredentialBindings(vendorBindings, 'VendorBinding', contextUser);
                if (vendorResolved) {
                    return vendorResolved;
                }

                const vendor = this.VendorsByID?.get(NormalizeUUID(modelVendor.VendorID));
                if (vendor?.CredentialTypeID) {
                    const defaultCreds = CredentialEngine.Instance.Credentials.filter(c =>
                        UUIDsEqual(c.CredentialTypeID, vendor.CredentialTypeID) &&
                        c.IsDefault === true &&
                        c.IsActive === true &&
                        CredentialEngine.Instance.GetExpirationStatus(c).usable
                    );
                    for (const defaultCred of defaultCreds) {
                        try {
                            const resolved = await CredentialEngine.Instance.getCredential(defaultCred.Name, {
                                credentialId: defaultCred.ID,
                                contextUser,
                                subsystem: 'AIEngine',
                            });
                            const formatted = FormatCredentialValuesForAIDriver(resolved.values);
                            if (formatted) {
                                return {
                                    Value: formatted,
                                    CredentialID: defaultCred.ID,
                                    CredentialName: defaultCred.Name,
                                    Source: 'VendorDefault',
                                };
                            }
                        } catch {
                            continue;
                        }
                    }
                }
            }
        } catch {
            // Fall back cleanly to environment API key resolution when CredentialEngine is unavailable.
        }
        return undefined;
    }

    private async tryResolveCredentialBindings(
        bindings: MJAICredentialBindingEntity[] | undefined,
        source: 'ModelVendorBinding' | 'VendorBinding',
        contextUser?: UserInfo
    ): Promise<ResolvedEngineModelCredential | undefined> {
        if (!bindings || bindings.length === 0) {
            return undefined;
        }
        for (const binding of bindings) {
            const credential = CredentialEngine.Instance.getCredentialById(binding.CredentialID);
            if (!credential || !credential.IsActive || !CredentialEngine.Instance.GetExpirationStatus(credential).usable) {
                continue;
            }
            try {
                const resolved = await CredentialEngine.Instance.getCredential(credential.Name, {
                    credentialId: credential.ID,
                    contextUser,
                    subsystem: 'AIEngine',
                });
                const formatted = FormatCredentialValuesForAIDriver(resolved.values);
                if (formatted) {
                    return {
                        Value: formatted,
                        CredentialID: credential.ID,
                        CredentialName: credential.Name,
                        Source: source,
                    };
                }
            } catch {
                continue;
            }
        }
        return undefined;
    }

    /**
     * Executes a simple completion task using the provided parameters.
     *
     * @param userPrompt The user message/query to send to the model
     * @param contextUser The user context for authentication and permissions
     * @param systemPrompt Optional system prompt to set context/persona for the model
     * @param model Optional specific model to use, otherwise uses highest power LLM
     * @param apiKey Optional API key to use with the model
     * @returns The text response from the LLM
     * @throws Error if user prompt is not provided or if there are issues with model creation
     */
    public async SimpleLLMCompletion(userPrompt: string, contextUser: UserInfo, systemPrompt?: string, model?: MJAIModelEntityExtended, apiKey?: string): Promise<string> {
        try {
            if (!userPrompt || userPrompt.length === 0) {
                throw new Error('User prompt not provided.');
            }

            const { modelInstance, modelToUse } = await this.PrepareLLMInstance(
                contextUser, model, apiKey
            );

            const messages = this.PrepareChatMessages(userPrompt, systemPrompt);
            const params = new ChatParams();
            params.messages = messages;
            params.model = modelToUse.APIName;

            const result = await modelInstance.ChatCompletion(params);

            if (result && result.success) {
                return result.data.choices[0].message.content;
            }
            else
                throw new Error(`Error executing LLM model ${modelToUse.Name} : ${result.errorMessage}`);
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * Executes multiple parallel chat completions with the same model but potentially different parameters.
     *
     * @param userPrompt The user's message/question to send to the model
     * @param contextUser The user context for authentication and logging
     * @param systemPrompt Optional system prompt to set the context/persona
     * @param iterations Number of parallel completions to run (default: 3)
     * @param temperatureIncrement The amount to increment temperature for each iteration (default: 0.1)
     * @param baseTemperature The starting temperature value (default: 0.7)
     * @param model Optional specific model to use, otherwise uses highest power LLM
     * @param apiKey Optional API key to use with the model
     * @param callbacks Optional callbacks for monitoring progress
     * @returns Array of ChatResult objects, one for each parallel completion
     */
    public async ParallelLLMCompletions(
        userPrompt: string,
        contextUser: UserInfo,
        systemPrompt?: string,
        iterations: number = 3,
        temperatureIncrement: number = 0.1,
        baseTemperature: number = 0.7,
        model?: MJAIModelEntityExtended,
        apiKey?: string,
        callbacks?: ParallelChatCompletionsCallbacks
    ): Promise<ChatResult[]> {
        try {
            if (!userPrompt || userPrompt.length === 0) {
                throw new Error('User prompt not provided.');
            }

            if (iterations < 1) {
                throw new Error('Iterations must be at least 1');
            }

            const { modelInstance, modelToUse } = await this.PrepareLLMInstance(
                contextUser, model, apiKey
            );

            const messages = this.PrepareChatMessages(userPrompt, systemPrompt);

            const paramsArray: ChatParams[] = Array(iterations).fill(0).map((_, i) => {
                const params = new ChatParams();
                params.messages = [...messages];
                params.model = modelToUse.APIName;
                params.temperature = baseTemperature + (i * temperatureIncrement);
                return params;
            });

            return await modelInstance.ChatCompletions(paramsArray, callbacks);
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }

    // ========================================================================
    // Embedding Methods
    // ========================================================================

    /**
     * Returns the active local embedding models, sorted with the highest power models first
     */
    public get LocalEmbeddingModels(): MJAIModelEntityExtended[] {
        const embeddingModels = this.Models.filter(m => {
            // Guard against AIModelType being non-string (defensive coding for data issues)
            const modelType = typeof m.AIModelType === 'string' ? m.AIModelType.trim().toLowerCase() : '';
            const vendor = typeof m.Vendor === 'string' ? m.Vendor.trim().toLowerCase() : '';
            return m.IsActive &&
                   modelType === this.EmbeddingModelTypeName.toLowerCase() &&
                   vendor === this.LocalEmbeddingModelVendorName.toLowerCase();
        });
        // Ties break by name, so every process picks the same default.
        return embeddingModels.sort((a, b) => (b.PowerRank || 0) - (a.PowerRank || 0) || a.Name.localeCompare(b.Name));
    }

    /** The resolved default for this process: undefined until resolved, null when it can't be. */
    private _defaultLocalEmbeddingModelID: string | null | undefined = undefined;

    /**
     * Environment variable naming the default local embedding model. It is read by every process
     * that embeds (MJAPI, the `mj` CLI, MCP/A2A servers, workers), so they all embed with, and judge
     * stored vectors against, the same model. Set it before start.
     */
    public static readonly DEFAULT_LOCAL_EMBEDDING_MODEL_ENV = 'MJ_DEFAULT_LOCAL_EMBEDDING_MODEL';

    /**
     * The local embedding model every platform path uses: entity save hooks, agent memory search,
     * QueryGen, and the semantic entity search fallback. It is the active local embedding model named
     * by the `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` environment variable, or the highest-PowerRank active
     * one when the variable is unset. A name that matches no active local model is an error: local
     * embedding stays off until it is fixed, rather than processes silently disagreeing on the model.
     *
     * Resolved once per process, so a catalog edit can't switch the model under the in-memory indexes
     * (notes, examples, tags, queries) built with it. Changing the model takes effect on restart.
     *
     * Call `Config()` first. Before the models load this returns null, the same as when no active
     * local model exists, and resolves on a later call once they have loaded.
     */
    public get DefaultLocalEmbeddingModel(): MJAIModelEntityExtended | null {
        if (this._defaultLocalEmbeddingModelID === undefined) {
            const models = this.LocalEmbeddingModels;
            if (models.length === 0) {
                return null; // not loaded yet, or no local models
            }
            const name = process.env[AIEngine.DEFAULT_LOCAL_EMBEDDING_MODEL_ENV]?.trim().toLowerCase();
            const model = name ? models.find(m => m.Name.trim().toLowerCase() === name) : models[0];
            if (!model) {
                LogError(`AIEngine: ${AIEngine.DEFAULT_LOCAL_EMBEDDING_MODEL_ENV} names "${name}", which is not an active local embedding model. Local embedding is off until it is fixed.`);
            }
            this._defaultLocalEmbeddingModelID = model?.ID ?? null;
        }
        return this.Models.find(m => UUIDsEqual(m.ID, this._defaultLocalEmbeddingModelID)) ?? null;
    }

    /**
     * Returns the highest power local embedding model
     */
    public get HighestPowerLocalEmbeddingModel(): MJAIModelEntityExtended | null {
        const models = this.LocalEmbeddingModels;
        return models && models.length > 0 ? models[0] : null;
    }

    /**
     * Returns the lowest power local embedding model
     */
    public get LowestPowerLocalEmbeddingModel(): MJAIModelEntityExtended | null {
        const models = this.LocalEmbeddingModels;
        return models && models.length > 0 ? models[models.length - 1] : null;
    }

    /**
     * Helper method that generates an embedding for the given text using the
     * {@link DefaultLocalEmbeddingModel}.
     *
     * @param options.inputType `'query'` for a search query, `'document'` (the default) for text
     *   that is stored and searched
     */
    public async EmbedTextLocal(text: string, options?: { inputType?: EmbeddingInputType }): Promise<{result: EmbedTextResult, model: MJAIModelEntityExtended} | null> {
        const model = this.DefaultLocalEmbeddingModel;
        if (!model) {
            LogError('AIEngine: No local embedding model found. Cannot generate embedding.');
            return null;
        }
        const result = await this.EmbedText(model, text, undefined, { inputType: options?.inputType });
        return result ? { result, model } : null;
    }

    /**
     * Shapes texts for an embedding call to `model`: each text gets the catalog prefix for
     * `inputType` (from the effective `ModelConfiguration.Embedding` section), and the model-vendor
     * row's `MaxInputTokens` is returned as the input cap. Both `EmbedText` and `AIEmbeddingRunner`
     * use it, so a model is embedded the same way on every path.
     *
     * @param vendorID the `MJ: AI Vendors` ID the call runs on; when omitted, the vendor row behind
     *   the model's own `DriverClass` and `APIName` is used
     */
    public PrepareEmbeddingInput(
        model: MJAIModelEntityExtended,
        texts: string[],
        inputType?: EmbeddingInputType,
        vendorID?: string
    ): { texts: string[]; maxInputTokens?: number } {
        const rows = (model.ModelVendors ?? []).filter(mv => vendorID
            ? UUIDsEqual(mv.VendorID, vendorID)
            : mv.DriverClass === model.DriverClass && mv.APIName === model.APIName);
        // A vendor can hold both a "Model Developer" and an "Inference Provider" row for one model;
        // the call runs on the inference row, so its prefixes and token cap are the ones that apply.
        const modelVendor = rows.find(mv => this.IsInferenceProvider(mv)) ?? rows[0];
        const config = this.GetEffectiveModelConfiguration(model.ID, modelVendor?.ID);
        return {
            texts: texts.map(text => ApplyEmbeddingInputPrefix(text, inputType, config)),
            maxInputTokens: modelVendor?.MaxInputTokens ?? model.InputTokenLimit ?? undefined,
        };
    }

    /**
     * Helper method to instantiate a class instance for the given model and calculate an embedding
     * vector from the provided text.
     *
     * Includes an LRU cache (see `_embeddingCache`) that dedupes concurrent calls for the same
     * (model, text) pair — the in-flight Promise is shared until it settles.
     *
     * @param options.bypassCache when true, skips the cache read but still populates it on success
     * @param options.noCache    when true, neither reads nor writes the cache (also forfeits
     *                            promise dedup — a `noCache` caller always re-infers, even if
     *                            an equivalent inference is already in flight)
     *
     * Empty/whitespace `text` short-circuits to `null` without invoking the embedding provider. A
     * failed embed (drivers return an empty vector) also returns `null`, so no caller stores or
     * searches with an empty vector.
     *
     * @param apiKey optional API key override; when omitted, the key for `model.DriverClass` is
     *               resolved with `GetAIAPIKey` (local drivers ignore it)
     */
    public async EmbedText(
        model: MJAIModelEntityExtended,
        text: string,
        apiKey?: string,
        options?: { bypassCache?: boolean; noCache?: boolean; inputType?: EmbeddingInputType; dimensions?: number }
    ): Promise<EmbedTextResult | null> {
        if (!text || text.trim().length === 0) {
            return null;
        }

        const bypassCache = options?.bypassCache ?? false;
        const noCache = options?.noCache ?? false;
        const inputType = options?.inputType;
        const dimensions = options?.dimensions;
        const prepared = this.PrepareEmbeddingInput(model, [text], inputType);
        const cacheKey = this.buildEmbeddingCacheKey(model.ID, prepared.texts[0], inputType, dimensions);

        if (!bypassCache && !noCache) {
            const cached = this._embeddingCache.Get(cacheKey);
            if (cached) {
                // Possibly an inference still in flight that will come back empty
                const result = await cached;
                return result?.vector?.length ? result : null;
            }
        }

        // Inference promise — installed in the cache *before* awaiting so concurrent
        // callers can share it (avoids redundant CPU-bound ONNX inference under load).
        const inferencePromise = (async (): Promise<EmbedTextResult | null> => {
            const params: EmbedTextParams = {
                text: prepared.texts[0],
                model: model.APIName,
                inputType,
                dimensions,
                maxInputTokens: prepared.maxInputTokens,
            };

            // BaseEmbeddings used directly: AIEngine sits below @memberjunction/ai-prompts in the dependency hierarchy.
            const modelVendor = this.findPrimaryInferenceVendorRow(model);
            const resolvedCred: ResolvedEngineModelCredential | undefined = apiKey
                ? { Value: apiKey, Source: 'RuntimeKey' }
                : modelVendor
                    ? await this.ResolveModelCredential(model, this._contextUser, modelVendor)
                    : (() => {
                        const envKey = GetAIAPIKey(model.DriverClass);
                        return envKey ? { Value: envKey, Source: 'Environment' as const } : undefined;
                    })();
            const effectiveApiKey = resolvedCred?.Value;
            const activePrivacyScope = GetActiveAIPrivacyScope();
            let requirement: EffectivePrivacyRequirement | null = null;
            if (this.PrivacyEvaluator) {
                const candidateReq = this.PrivacyEvaluator.ResolveEffectiveRequirement({
                    ConfigurationId: activePrivacyScope?.ConfigurationId ?? null,
                    InheritedRequirementIds: activePrivacyScope?.RequirementIDs ?? [],
                });
                if (candidateReq) {
                    const checked = await this.AssertPrivacyCompliance({
                        Model: model,
                        ModelVendor: modelVendor,
                        DriverClass: model.DriverClass,
                        CredentialID: resolvedCred?.CredentialID ?? null,
                        CredentialSource: resolvedCred?.Source ?? 'Keyless',
                        Subsystem: 'AIEngine.EmbedText',
                        ContextUser: this._contextUser,
                    });
                    requirement = checked.requirement;
                }
            }
            const embedding = RunWithAuthorizedPrivacyDriver(
                requirement?.SourceRequirements.map((r) => r.ID),
                () => MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(
                    BaseEmbeddings,
                    model.DriverClass,
                    effectiveApiKey
                )
            );

            if (!embedding) {
                LogError(`AIEngine: Failed to create embedding instance for model ${model.Name}. Skipping embedding generation.`);
                return null;
            }

            return await embedding.EmbedText(params);
        })();

        if (!noCache) {
            this._embeddingCache.Set(cacheKey, inferencePromise);
            // Evict failed/empty results so we don't trap a bad cached entry.
            // Check-then-delete so we don't evict a newer entry that replaced
            // ours (e.g. a later `bypassCache` caller overwrote the slot, or LRU
            // rotated us out and a fresh inference took the key).
            const evictIfStillOurs = () => {
                if (this._embeddingCache.Get(cacheKey) === inferencePromise) {
                    this._embeddingCache.Delete(cacheKey);
                }
            };
            inferencePromise
                .then(result => {
                    if (!result || !result.vector || result.vector.length === 0) {
                        evictIfStillOurs();
                    }
                })
                .catch(evictIfStillOurs);
        }

        const result = await inferencePromise;
        return result?.vector?.length ? result : null;
    }

    /**
     * Generates a single embedding vector from multimodal content (text and/or interleaved
     * image/audio/video/document blocks) using the given model's embedding provider.
     *
     * This is the multimodal counterpart to {@link EmbedText}. Text-only content is routed through
     * EmbedText so it reuses that method's caching, in-flight dedup, and empty-text guard. Actual
     * media content takes the uncached provider path — multimodal payloads carry large base64 media
     * that make a text-style cache key impractical and rarely repeat; providers that can't embed the
     * media reject it.
     *
     * @param model   the embedding model to use (provides DriverClass + APIName)
     * @param content text, or interleaved text+media blocks, to embed into one fused vector
     * @param apiKey  optional API key override; when omitted, the key for `model.DriverClass` is
     *                resolved with `GetAIAPIKey`
     * @returns the embedding result, or null if the provider instance couldn't be created
     */
    public async EmbedContent(
        model: MJAIModelEntityExtended,
        content: ChatMessageContent,
        apiKey?: string
    ): Promise<EmbedContentResult | null> {
        // Text-only content reuses the cached EmbedText path (EmbedContentResult === EmbedTextResult).
        if (typeof content === 'string') {
            return this.EmbedText(model, content, apiKey);
        }

        // BaseEmbeddings used directly: AIEngine sits below @memberjunction/ai-prompts in the dependency hierarchy.
        const modelVendor = this.findPrimaryInferenceVendorRow(model);
        const resolvedCred: ResolvedEngineModelCredential | undefined = apiKey
            ? { Value: apiKey, Source: 'RuntimeKey' }
            : await this.ResolveModelCredential(model, this._contextUser, modelVendor);
        const effectiveApiKey = resolvedCred?.Value;
        const { requirement } = await this.AssertPrivacyCompliance({
            Model: model,
            ModelVendor: modelVendor,
            DriverClass: model.DriverClass,
            CredentialID: resolvedCred?.CredentialID ?? null,
            CredentialSource: resolvedCred?.Source ?? 'Keyless',
            Subsystem: 'AIEngine.EmbedContent',
            ContextUser: this._contextUser,
        });
        const embedding = RunWithAuthorizedPrivacyDriver(
            requirement?.SourceRequirements.map((r) => r.ID),
            () => MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(
                BaseEmbeddings,
                model.DriverClass,
                effectiveApiKey
            )
        );

        if (!embedding) {
            LogError(`AIEngine: Failed to create embedding instance for model ${model.Name}. Skipping embedding generation.`);
            return null;
        }

        const params: EmbedContentParams = { content, model: model.APIName };
        return await embedding.EmbedContent(params);
    }

    // ========================================================================
    // Semantic Search Methods
    // ========================================================================

    /**
     * Checks whether `service` holds at least one candidate matching `filter` before running
     * an embedding model call. Fails open (`true`) for minimal test doubles that omit `HasMatching`.
     */
    private hasMatchingVectorCandidate<TMetadata>(
        service: SimpleVectorService<TMetadata>,
        filter: (metadata: TMetadata) => boolean
    ): boolean {
        if (typeof service.HasMatching === 'function') {
            return service.HasMatching(filter);
        }
        return true;
    }

    /**
     * Find notes similar to query text using semantic search.
     * Falls back to returning notes from cache if vector service is unavailable.
     */
    public async FindSimilarAgentNotes(
        queryText: string,
        agentId?: string,
        userId?: string,
        companyId?: string,
        topK: number = 5,
        minSimilarity: number = 0.5,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): Promise<NoteMatchResult[]> {
        await this.ensureEmbeddingsGenerated();
        if (!this._noteVectorService) {
            LogError('FindSimilarAgentNotes: Note vector service not initialized. Falling back to cached notes without semantic ranking.');
            return this.fallbackGetNotesFromCache(agentId, userId, companyId, topK, additionalFilter);
        }

        if (!queryText || queryText.trim().length === 0) {
            throw new Error('queryText cannot be empty');
        }

        const composedFilter = this.composeNoteFilters(agentId, userId, companyId, additionalFilter);
        if (!this.hasMatchingVectorCandidate(this._noteVectorService, composedFilter)) {
            return [];
        }

        const queryEmbedding = await this.EmbedTextLocal(queryText, { inputType: 'query' });
        if (!queryEmbedding || !queryEmbedding.result || queryEmbedding.result.vector.length === 0) {
            LogError('FindSimilarAgentNotes: Failed to generate embedding for query text. Falling back to cached notes.');
            return this.fallbackGetNotesFromCache(agentId, userId, companyId, topK, additionalFilter);
        }

        // Async: on a server the scan runs off the event loop (worker pool / native backend)
        const results = await this._noteVectorService.FindNearestAsync(
            queryEmbedding.result.vector,
            topK,
            minSimilarity,
            undefined,
            composedFilter
        );

        return results.map(r => ({
            note: r.metadata.noteEntity,
            similarity: r.score
        }));
    }

    /**
     * Compose base scope filters (agentId/userId/companyId) with an optional additional filter
     * into a single filter callback for use with FindNearest.
     *
     * Status filtering is NOT performed here. The invariant the retrieval path relies on is:
     * `_noteVectorService` contains an entry for a note iff its persisted Status is `'Active'`.
     * That invariant is maintained write-side by `MJAIAgentNoteEntityServer.Save()`, which calls
     * `AddOrUpdateSingleNoteEmbedding` on Active saves and `RemoveSingleNoteEmbedding` on
     * non-Active saves. Deletes are handled by the same subclass's `Delete()` override.
     *
     * This avoids a subtle bug the earlier Status-check-at-retrieval approach had: BaseAIEngine
     * overrides `AdditionalLoading()`, which disables BaseEngine's immediate-mutation path for
     * `_agentNotes`. Newly-created notes don't appear in `this.AgentNotes` until the next
     * `Config(true)` — so any retrieval-time lookup against that cache returned `undefined` for
     * post-startup notes and rejected everything.
     */
    private static getAncestorAgentIds(instance: AIEngine | undefined, agentId?: string): UUIDSet {
        const ids =
            agentId && typeof instance?.GetAgentInheritanceChain === 'function'
                ? instance.GetAgentInheritanceChain(agentId).slice(0, -1).map(a => a.ID)
                : [];
        return new UUIDSet(ids);
    }

    /**
     * Evaluates whether a note with the given scope dimensions is visible to a caller
     * supplying `(agentId, userId, companyId)`. Omitted caller dimensions never act as
     * wildcards: only notes with that dimension unset (`null`/`undefined`) remain visible.
     */
    private static matchesNoteScope(
        noteAgentId: string | null | undefined,
        noteUserId: string | null | undefined,
        noteCompanyId: string | null | undefined,
        agentId: string | undefined,
        userId: string | undefined,
        companyId: string | undefined,
        ancestorIdSet: UUIDSet
    ): boolean {
        if (!agentId) {
            if (noteAgentId != null && noteAgentId !== '') return false;
        } else if (noteAgentId != null && noteAgentId !== '') {
            const isDirect = UUIDsEqual(noteAgentId, agentId);
            const isInheritedOrgNote =
                (noteUserId == null || noteUserId === '') && ancestorIdSet.Has(noteAgentId);
            if (!isDirect && !isInheritedOrgNote) return false;
        }

        if (!userId) {
            if (noteUserId != null && noteUserId !== '') return false;
        } else if (noteUserId != null && noteUserId !== '' && !UUIDsEqual(noteUserId, userId)) {
            return false;
        }

        if (!companyId) {
            if (noteCompanyId != null && noteCompanyId !== '') return false;
        } else if (noteCompanyId != null && noteCompanyId !== '' && !UUIDsEqual(noteCompanyId, companyId)) {
            return false;
        }

        return true;
    }

    protected composeNoteFilters(
        agentId?: string,
        userId?: string,
        companyId?: string,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): ((metadata: NoteEmbeddingMetadata) => boolean) {
        const ancestorIdSet = AIEngine.getAncestorAgentIds(this, agentId);
        const baseFilter = (metadata: NoteEmbeddingMetadata): boolean =>
            AIEngine.matchesNoteScope(
                metadata.agentId,
                metadata.userId,
                metadata.companyId,
                agentId,
                userId,
                companyId,
                ancestorIdSet
            );

        if (additionalFilter) {
            return (metadata: NoteEmbeddingMetadata): boolean =>
                baseFilter(metadata) && additionalFilter(metadata);
        }
        return baseFilter;
    }

    /**
     * Fallback method to get notes from cache when vector service is unavailable.
     * Returns notes filtered by scope, sorted by creation date.
     */
    protected fallbackGetNotesFromCache(
        agentId?: string,
        userId?: string,
        companyId?: string,
        topK: number = 5,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): NoteMatchResult[] {
        const ancestorIdSet = AIEngine.getAncestorAgentIds(this, agentId);
        const notes = this.AgentNotes.filter(n => {
            if (!IsInjectableNoteStatus(n.Status)) return false;
            if (!AIEngine.matchesNoteScope(n.AgentID, n.UserID, n.CompanyID, agentId, userId, companyId, ancestorIdSet)) {
                return false;
            }
            if (additionalFilter && !additionalFilter(this.packageNoteMetadata(n))) return false;
            return true;
        });

        // Sort by creation date (most recent first) and take topK
        const sorted = notes
            .sort((a, b) => ToEpochMs(b.__mj_CreatedAt) - ToEpochMs(a.__mj_CreatedAt))
            .slice(0, topK);

        // Return with similarity of 0 to indicate no semantic ranking was applied
        return sorted.map(note => ({
            note,
            similarity: 0
        }));
    }

    /**
     * Find examples similar to query text using semantic search.
     * Falls back to returning examples from cache if vector service is unavailable.
     */
    public async FindSimilarAgentExamples(
        queryText: string,
        agentId?: string,
        userId?: string,
        companyId?: string,
        topK: number = 3,
        minSimilarity: number = 0.5,
        additionalFilter?: (metadata: ExampleEmbeddingMetadata) => boolean
    ): Promise<ExampleMatchResult[]> {
        await this.ensureEmbeddingsGenerated();
        if (!this._exampleVectorService) {
            LogError('FindSimilarAgentExamples: Example vector service not initialized. Falling back to cached examples without semantic ranking.');
            return this.fallbackGetExamplesFromCache(agentId, userId, companyId, topK, additionalFilter);
        }

        if (!queryText || queryText.trim().length === 0) {
            throw new Error('queryText cannot be empty');
        }

        const composedFilter = this.composeExampleFilters(agentId, userId, companyId, additionalFilter);
        if (!this.hasMatchingVectorCandidate(this._exampleVectorService, composedFilter)) {
            return [];
        }

        const queryEmbedding = await this.EmbedTextLocal(queryText, { inputType: 'query' });
        if (!queryEmbedding || !queryEmbedding.result || queryEmbedding.result.vector.length === 0) {
            LogError('FindSimilarAgentExamples: Failed to generate embedding for query text. Falling back to cached examples.');
            return this.fallbackGetExamplesFromCache(agentId, userId, companyId, topK, additionalFilter);
        }

        const results = await this._exampleVectorService.FindNearestAsync(
            queryEmbedding.result.vector,
            topK,
            minSimilarity,
            undefined,
            composedFilter
        );

        return results.map(r => ({
            example: r.metadata.exampleEntity,
            similarity: r.score
        }));
    }

    /**
     * Compose base scope filters (agentId/userId/companyId) with an optional additional filter
     * into a single filter callback for use with FindNearest on examples.
     *
     * Mirrors `composeNoteFilters`: Status filtering is NOT performed here. The vector store
     * is kept in sync with persisted Status by `MJAIAgentExampleEntityServer.Save()` /
     * `Delete()`, which call `AddOrUpdateSingleExampleEmbedding` / `RemoveSingleExampleEmbedding`
     * based on the example's current Status.
     */
    protected composeExampleFilters(
        agentId?: string,
        userId?: string,
        companyId?: string,
        additionalFilter?: (metadata: ExampleEmbeddingMetadata) => boolean
    ): ((metadata: ExampleEmbeddingMetadata) => boolean) {
        const baseFilter = (metadata: ExampleEmbeddingMetadata): boolean => {
            if (agentId && metadata.agentId && !UUIDsEqual(metadata.agentId, agentId)) return false;
            if (userId && metadata.userId && !UUIDsEqual(metadata.userId, userId)) return false;
            if (companyId && metadata.companyId && !UUIDsEqual(metadata.companyId, companyId)) return false;
            return true;
        };

        if (additionalFilter) {
            return (metadata: ExampleEmbeddingMetadata): boolean =>
                baseFilter(metadata) && additionalFilter(metadata);
        }
        return baseFilter;
    }

    /**
     * Fallback method to get examples from cache when vector service is unavailable.
     * Returns examples filtered by scope, sorted by success score then creation date.
     */
    private fallbackGetExamplesFromCache(
        agentId?: string,
        userId?: string,
        companyId?: string,
        topK: number = 3,
        additionalFilter?: (metadata: ExampleEmbeddingMetadata) => boolean
    ): ExampleMatchResult[] {
        const examples = this.AgentExamples.filter(e => {
            if (e.Status !== 'Active') return false;
            if (agentId && !UUIDsEqual(e.AgentID, agentId)) return false;
            if (userId && !UUIDsEqual(e.UserID, userId) && e.UserID !== null) return false;
            if (companyId && !UUIDsEqual(e.CompanyID, companyId) && e.CompanyID !== null) return false;
            if (additionalFilter && !additionalFilter(this.packageExampleMetadata(e))) return false;
            return true;
        });

        // Sort by success score (highest first), then by creation date (most recent first)
        const sorted = examples
            .sort((a, b) => {
                const scoreA = a.SuccessScore ?? 0;
                const scoreB = b.SuccessScore ?? 0;
                if (scoreB !== scoreA) return scoreB - scoreA;
                return ToEpochMs(b.__mj_CreatedAt) - ToEpochMs(a.__mj_CreatedAt);
            })
            .slice(0, topK);

        // Return with similarity of 0 to indicate no semantic ranking was applied
        return sorted.map(example => ({
            example,
            similarity: 0
        }));
    }

    // ========================================================================
    // Deprecated AI Action Methods
    // ========================================================================

    /**
     * @deprecated Entity AI Actions are deprecated. Use AIPromptRunner with the new AI Prompt system instead.
     */
    public async ExecuteEntityAIAction(params: EntityAIActionParams): Promise<BaseResult> {
        const startTime = new Date();
        try {
            const entityAction = this.EntityAIActions.find(ea => UUIDsEqual(ea.ID, params.entityAIActionId));
            if (!entityAction)
                throw new Error(`Entity AI Action ${params.entityAIActionId} not found.`);

            const action = this.Actions.find(a => UUIDsEqual(a.ID, entityAction.AIActionID));
            if (!action)
                throw new Error(`Action ${entityAction.AIActionID} not found, from the EntityAIAction ${params.entityAIActionId}.`);

            if (entityAction.SkipIfOutputFieldNotEmpty &&
                entityAction.OutputType.trim().toLowerCase() === 'field') {
                const val = params.entityRecord.Get(entityAction.OutputField);
                if (val && val.length > 0)
                    return null as unknown as BaseResult;
            }

            const entityPrompt = params.systemPrompt ? params.systemPrompt :
                                    (entityAction.Prompt && entityAction.Prompt.length > 0 ? entityAction.Prompt : action.DefaultPrompt);

            const userMessage = params.userPrompt ? params.userPrompt : this.markupUserMessage(params.entityRecord, entityAction.UserMessage);

            const modelId = entityAction.AIModelID || action.DefaultModelID;
            const model = this.Models.find(m => UUIDsEqual(m.ID, modelId));

            const entityParams = {
                name: entityAction.Name,
                actionId: entityAction.AIActionID,
                modelId: modelId,
                systemPrompt: entityPrompt,
                userMessage: userMessage,
                apiKey: await this.ResolveModelAPIKey(model!, this._contextUser),
                result: null as BaseResult | null
            }
            if (!await params.entityRecord.BeforeEntityAIAction(entityParams))
                return null as unknown as BaseResult;

            const results = await this.ExecuteAIAction({
                actionId: entityParams.actionId,
                modelId: entityParams.modelId,
                systemPrompt: entityParams.systemPrompt,
                userPrompt: entityParams.userMessage,
                modelName: model!.Name
            });

            if (results) {
                const sOutput = this.GetStringOutputFromActionResults(action, results);

                entityParams.result = results;
                if (!await params.entityRecord.AfterEntityAIAction(entityParams))
                    return results;

                if (entityAction.OutputType.trim().toLowerCase() === 'field') {
                    params.entityRecord.Set(entityAction.OutputField, sOutput);
                    if (entityAction.TriggerEvent.trim().toLowerCase() === 'after save') {
                        await params.entityRecord.Save({
                            SkipEntityAIActions: true,
                            IgnoreDirtyState: false
                        });
                    }
                }
                else if (entityAction.OutputType.trim().toLowerCase() === 'entity') {
                    const md = this.Provider;
                    const newRecord = await md.GetEntityObject(entityAction.OutputEntity);
                    newRecord.NewRecord();
                    newRecord.Set('EntityID', params.entityRecord.EntityInfo.ID);
                    // Use concatenated key format to properly support both single and composite primary keys
                    newRecord.Set('RecordID', params.entityRecord.PrimaryKey.ToConcatenatedString());
                    newRecord.Set(entityAction.OutputField, sOutput);
                    await newRecord.Save();
                }
            }

            return results;
        }
        catch (err) {
            LogError('AIEngine: ExecuteEntityAIAction failed', undefined, err instanceof Error ? err : undefined);
            return {
                success: false,
                startTime: startTime,
                endTime: new Date(),
                timeElapsed: new Date().getTime() - startTime.getTime(),
                errorMessage: (err as Error).message,
                exception: err
            }
        }
    }

    protected markupUserMessage(entityRecord: BaseEntity, userMessage: string): string {
        let temp = userMessage
        const markupTokens = temp.match(/{[a-zA-Z0-9]+}/g);
        if (markupTokens && markupTokens.length > 0) {
            markupTokens.forEach(token => {
                const fieldName = token.replace('{','').replace('}','');
                const fieldValue = entityRecord.Get(fieldName);
                // Function replacement — field data may contain `$`. See issue #3171.
                const replacement = fieldValue ? String(fieldValue) : '';
                temp = temp.replace(token, () => replacement);
            });
        }
        return temp;
    }

    /**
     * @deprecated AI Actions are deprecated. Use AIPromptRunner with the new AI Prompt system instead.
     */
    public async ExecuteAIAction(params: AIActionParams): Promise<BaseResult> {
        const action = this.Actions.find(a => UUIDsEqual(a.ID, params.actionId));
        if (!action)
            throw new Error(`Action ${params.actionId} not found.`);
        if (action.IsActive === false)
            throw new Error(`Action ${params.actionId} is not active.`);

        const model = this.Models.find(m => UUIDsEqual(m.ID, params.modelId));
        if (!model)
            throw new Error(`Model ${params.modelId} not found.`);
        if (model.IsActive === false)
            throw new Error(`Model ${params.modelId} is not active.`);

        const modelVendor = this.findPrimaryInferenceVendorRow(model);
        const resolvedCred = await this.ResolveModelCredential(model, this._contextUser, modelVendor);
        const { requirement } = await this.AssertPrivacyCompliance({
            Model: model,
            ModelVendor: modelVendor,
            DriverClass: model.DriverClass,
            CredentialID: resolvedCred?.CredentialID ?? null,
            CredentialSource: resolvedCred?.Source ?? 'Keyless',
            Subsystem: 'AIEngine.ExecuteAIAction',
            ContextUser: this._contextUser,
        });
        const driver: BaseModel = await this.getDriver(
            model,
            resolvedCred?.Value ?? '',
            requirement?.SourceRequirements.map((r) => r.ID)
        );
        if (driver) {
            const modelParams = <ChatParams>{
                model: params.modelName,
                messages: [
                    {
                        role: 'system',
                        content: params.systemPrompt
                    },
                    {
                        role: 'user',
                        content: params.userPrompt
                    },
                ],
            }
            switch (action.Name.trim().toLowerCase()) {
                case 'classify':
                    const classifyResult = await (<BaseLLM>driver).ClassifyText(modelParams);
                    return classifyResult;
                case 'summarize':
                    const summarizeResult = await (<BaseLLM>driver).SummarizeText(modelParams);
                    return summarizeResult;
                case 'chat':
                    const chatResult = await (<BaseLLM>driver).ChatCompletion(modelParams);
                    return chatResult;
                default:
                    throw new Error(`Action ${action.Name} not supported.`);
            }
        }
        else
            throw new Error(`Driver ${model.DriverClass} not found or couldn't be loaded.`);
    }

    /**
     * @deprecated This method is related to deprecated AI Actions. Use AIPromptRunner instead.
     */
    protected GetStringOutputFromActionResults(action: MJAIActionEntity, result: BaseResult): string {
        switch (action.Name.trim().toLowerCase()) {
            case 'classify':
                const classifyResult = <ClassifyResult>result;
                return classifyResult.tags.map(t => t.tag).join(', ');
            case 'summarize':
                const summarizeResult = <SummarizeResult>result;
                return summarizeResult.summaryText;
            case 'chat':
                const chatResult = <ChatResult>result;
                return chatResult.data.choices[0].message.content;
            default:
                throw new Error(`Action ${action.Name} not supported.`);
        }
    }

    protected async getDriver(
        model: MJAIModelEntityExtended,
        apiKey: string,
        authorizedRequirementIds?: ReadonlyArray<string>
    ): Promise<BaseModel> {
        const driverClassName = model.DriverClass;
        const driverModuleName = model.DriverImportPath;
        try {
            // DriverImportPath names a package this package does not declare, so it loads from the
            // host application (#3741). Skipped when the class is already registered, e.g. by the
            // host's class-registration manifest.
            const alreadyRegistered = MJGlobal.Instance.ClassFactory.GetRegistration(BaseModel, driverClassName) != null;
            if (driverModuleName && driverModuleName.length > 0 && !alreadyRegistered) {
                const driverModule = await ImportFromHost(driverModuleName);
                if (!driverModule)
                    throw new Error(`Error loading driver module '${driverModuleName}'`);
            }
            return RunWithAuthorizedPrivacyDriver(authorizedRequirementIds, () =>
                MJGlobal.Instance.ClassFactory.CreateInstance<BaseModel>(BaseModel, driverClassName, apiKey)
            );
        }
        catch (e) {
            throw new Error(`Error loading driver '${driverModuleName}' / '${driverClassName}' : ${(e as Error).message}`);
        }
    }
}

