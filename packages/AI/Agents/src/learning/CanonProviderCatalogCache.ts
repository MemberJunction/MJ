/**
 * @fileoverview Provider- and principal-scoped AI & Action metadata catalog cache for multi-database
 * MJ deployments (Astra R5-H3, R10-H5, R12-M1/M3; Opus R12-M2/L1).
 *
 * Loads secondary-provider catalogs directly via `RunView.FromMetadataProvider(provider)` with
 * `BypassCache: true`, keeping snapshots and in-flight reads isolated inside each top-level
 * `AsyncLocalStorage` execution scope so overlapping executions never join stale pre-revocation
 * refreshes while concurrent lookups within one run share a single load.
 *
 * @module @memberjunction/ai-agents
 */

import { ActionEngineBase, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    type MJActionParamEntity,
    type MJAIAgentActionEntity,
    type MJAIAgentCategoryEntity,
    type MJAIAgentClientToolEntity,
    type MJAIAgentConfigurationEntity,
    type MJAIAgentEntity,
    type MJAIAgentPermissionEntity,
    type MJAIAgentPersonaEntity,
    type MJAIAgentPromptEntity,
    type MJAIAgentRelationshipEntity,
    type MJAIAgentSkillEntity,
    type MJAIAgentStepEntity,
    type MJAIAgentStepPathEntity,
    type MJAIAgentTypeEntity,
    type MJAIClientToolDefinitionEntity,
    type MJAIConfigurationEntity,
    type MJAIConfigurationParamEntity,
    type MJAIModelTypeEntity,
    type MJAIModelVendorEntity,
    type MJAIPersonaEntity,
    type MJAIPromptModelEntity,
    type MJAIVendorEntity,
    type MJAIVendorTypeDefinitionEntity,
    type MJScopedPromptConfigEntity,
    type MJScopedPromptPartEntity,
} from '@memberjunction/core-entities';
import { IsSecondaryProviderRelativeToEngine } from '@memberjunction/ai-prompts';
import type { AIModelConfiguration } from '@memberjunction/ai';
import type {
    MJAIAgentEntityExtended,
    MJAIModelEntityExtended,
    MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import type {
    AIEngineBase,
    EffectiveAgentPersona,
    ResolvedVendorPreferenceConfig,
    StackedAdditionalInstruction,
} from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import {
    FindSecondaryActiveAgentConfigurationPreset,
    ResolveSecondaryAgentConfigurationPresets,
    ResolveSecondaryClientToolsForAgent,
} from './CanonProviderMemoryLoader';
import {
    ResolveProviderScopedAgentInheritanceChain,
    ResolveProviderScopedAgentPersona,
    ResolveProviderScopedEffectiveAgentCascade,
    ResolveProviderScopedEffectiveModelConfiguration,
    ResolveProviderScopedStackedAdditionalInstructions,
    ResolveProviderScopedVendorPreferenceConfig,
    type ProviderScopedEffectiveAgentProperties,
} from './CanonProviderAgentCascade';
import {
    DeleteExecutionScopedCatalogSnapshot,
    GetExecutionScopedCatalogSnapshot,
    MarkCatalogRefreshedInCurrentExecution,
    RunCoordinatedCatalogLoad,
    SetExecutionScopedCatalogSnapshot,
    WasCatalogRefreshedInCurrentExecution,
} from './CanonProviderSecondaryTemplate';

/** Provider-scoped AI metadata catalog accepted across Canon learning/review/replay helpers. */
export type CanonAIEngineCatalog = AIEngine | AIEngineBase | ProviderScopedAICatalogSnapshot;

/**
 * Typed capability slice consumed by `BuildAgentBaseCatalog` and `ApplySubAgentChanges` so both
 * primary `AIEngine` and secondary `ProviderScopedAICatalogSnapshot` pass without casting (Astra R12-M3).
 */
export interface AgentBaseCatalogEngine {
    readonly Agents: ReadonlyArray<MJAIAgentEntityExtended>;
    readonly AgentRelationships?: ReadonlyArray<MJAIAgentRelationshipEntity>;
    GetAgentInheritanceChain?(agentId: string): ReadonlyArray<MJAIAgentEntity>;
    GetAgentConfigurationPresets?(agentId: string, activeOnly?: boolean): MJAIAgentConfigurationEntity[];
}

/**
 * Lightweight, connection-isolated AI catalog snapshot loaded directly via
 * `RunView.FromMetadataProvider(provider)` when a process serves multiple database connections
 * whose `BaseEngine` singletons remain bound to the first connection (Astra R5-H3 / R12-M1/M3).
 */
export interface ProviderScopedAICatalogSnapshot extends AgentBaseCatalogEngine {
    readonly Loaded: boolean;
    readonly ProviderToUse: IMetadataProvider;
    readonly Prompts: MJAIPromptEntityExtended[];
    readonly PromptModels: MJAIPromptModelEntity[];
    readonly Models: MJAIModelEntityExtended[];
    readonly ModelTypes: MJAIModelTypeEntity[];
    readonly Vendors: MJAIVendorEntity[];
    readonly VendorTypeDefinitions?: MJAIVendorTypeDefinitionEntity[];
    readonly ModelVendors: MJAIModelVendorEntity[];
    readonly Configurations: MJAIConfigurationEntity[];
    readonly ConfigurationParams?: MJAIConfigurationParamEntity[];
    readonly Agents: MJAIAgentEntityExtended[];
    readonly AgentTypes: MJAIAgentTypeEntity[];
    readonly AgentCategories?: MJAIAgentCategoryEntity[];
    readonly AgentActions?: MJAIAgentActionEntity[];
    readonly AgentPrompts?: MJAIAgentPromptEntity[];
    readonly AgentRelationships: MJAIAgentRelationshipEntity[];
    readonly AgentPermissions?: MJAIAgentPermissionEntity[];
    readonly AgentSkills?: MJAIAgentSkillEntity[];
    readonly AgentConfigurations?: MJAIAgentConfigurationEntity[];
    readonly AgentClientTools?: MJAIAgentClientToolEntity[];
    readonly ClientToolDefinitions?: MJAIClientToolDefinitionEntity[];
    readonly Personas?: MJAIPersonaEntity[];
    readonly AgentPersonas?: MJAIAgentPersonaEntity[];
    readonly ScopedPromptParts?: MJScopedPromptPartEntity[];
    readonly ScopedPromptConfigs?: MJScopedPromptConfigEntity[];
    readonly AgentSteps: MJAIAgentStepEntity[];
    readonly AgentStepPaths: MJAIAgentStepPathEntity[];
    readonly Actions?: MJActionEntityExtended[];
    readonly ActionParams?: MJActionParamEntity[];
    readonly ActionsLoadedFromProvider?: boolean;
    Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void>;
    GetAgentSteps(agentId: string, status?: string): MJAIAgentStepEntity[];
    GetAgentStepByID(stepId: string): MJAIAgentStepEntity | null;
    GetPathsFromStep(stepId: string): MJAIAgentStepPathEntity[];
    GetAgentInheritanceChain(agentId: string): MJAIAgentEntity[];
    GetClientToolsForAgent(agentId: string): MJAIClientToolDefinitionEntity[];
    GetAgentConfigurationPresets(agentId: string, activeOnly?: boolean): MJAIAgentConfigurationEntity[];
    FindActiveAgentConfigurationPreset(agentId: string, presetName: string): MJAIAgentConfigurationEntity | undefined;
    GetEffectiveModelConfiguration(modelID: string, vendorModelVendorID?: string): AIModelConfiguration | null;
    GetVendorPreferenceConfig(configurationId?: string): ResolvedVendorPreferenceConfig | null;
    GetStackedAdditionalInstructions(agentId: string): StackedAdditionalInstruction[];
    ResolveAgentPersona(agentId: string, options?: { preferredPersonaId?: string | null }): EffectiveAgentPersona | null;
}

interface ProviderScopedActionCatalogSnapshot {
    readonly Loaded: boolean;
    readonly Actions: MJActionEntityExtended[];
    readonly ActionParams: MJActionParamEntity[];
    readonly LoadedFromProvider: boolean;
}

interface VersionedCatalogEntry<T> {
    readonly Generation: number;
    readonly Value: T;
}

let nextCatalogLoadGeneration = 0;
const providerCatalogCache = new WeakMap<IMetadataProvider, Map<string, VersionedCatalogEntry<ProviderScopedAICatalogSnapshot>>>();
const providerActionCatalogCache = new WeakMap<IMetadataProvider, Map<string, VersionedCatalogEntry<ProviderScopedActionCatalogSnapshot>>>();

function getCachedForPrincipal<T>(
    kind: 'ai' | 'action',
    cache: WeakMap<IMetadataProvider, Map<string, VersionedCatalogEntry<T>>>,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): T | undefined {
    const scoped = GetExecutionScopedCatalogSnapshot<T>(kind, provider, contextUser);
    if (scoped !== undefined) {
        return scoped;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    return userKey ? cache.get(provider)?.get(userKey)?.Value : undefined;
}

function setCachedForPrincipal<T>(
    kind: 'ai' | 'action',
    cache: WeakMap<IMetadataProvider, Map<string, VersionedCatalogEntry<T>>>,
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    value: T,
    generation: number,
): void {
    SetExecutionScopedCatalogSnapshot(kind, provider, contextUser, value);
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) return;
    let byUser = cache.get(provider);
    if (!byUser) {
        byUser = new Map<string, VersionedCatalogEntry<T>>();
        cache.set(provider, byUser);
    }
    const prev = byUser.get(userKey);
    if (!prev || generation >= prev.Generation) {
        byUser.set(userKey, { Generation: generation, Value: value });
    }
}

function deleteCachedForPrincipal<T>(
    kind: 'ai' | 'action',
    cache: WeakMap<IMetadataProvider, Map<string, VersionedCatalogEntry<T>>>,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): void {
    DeleteExecutionScopedCatalogSnapshot(kind, provider, contextUser);
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (userKey) cache.get(provider)?.delete(userKey);
}

/**
 * Returns `true` ONLY when `engine` is genuinely bound to `provider` (same provider instance or
 * same non-empty `InstanceConnectionString`). Delegates to `IsSecondaryProviderRelativeToEngine`
 * so `TemplateEngineServer` unwraps to `TemplateEngineBase.Instance` identically across packages
 * (Astra R5-H3 / Opus R5-M3 / Opus R13-H1).
 */
export function IsEngineBoundToProvider(
    engine: object | null | undefined,
    provider: IMetadataProvider | null | undefined,
): boolean {
    if (!engine || !provider) {
        return true;
    }
    return !IsSecondaryProviderRelativeToEngine(engine, provider);
}

function createLiveIsolatedCatalog(provider: IMetadataProvider, contextUser?: UserInfo): ProviderScopedAICatalogSnapshot {
    const snap = (): ProviderScopedAICatalogSnapshot | undefined => getCachedForPrincipal('ai', providerCatalogCache, provider, contextUser);
    return {
        get Loaded(): boolean { return snap()?.Loaded ?? false; },
        ProviderToUse: provider,
        get Prompts(): MJAIPromptEntityExtended[] { return snap()?.Prompts ?? []; },
        get PromptModels(): MJAIPromptModelEntity[] { return snap()?.PromptModels ?? []; },
        get Models(): MJAIModelEntityExtended[] { return snap()?.Models ?? []; },
        get ModelTypes(): MJAIModelTypeEntity[] { return snap()?.ModelTypes ?? []; },
        get Vendors(): MJAIVendorEntity[] { return snap()?.Vendors ?? []; },
        get VendorTypeDefinitions(): MJAIVendorTypeDefinitionEntity[] { return snap()?.VendorTypeDefinitions ?? []; },
        get ModelVendors(): MJAIModelVendorEntity[] { return snap()?.ModelVendors ?? []; },
        get Configurations(): MJAIConfigurationEntity[] { return snap()?.Configurations ?? []; },
        get ConfigurationParams(): MJAIConfigurationParamEntity[] { return snap()?.ConfigurationParams ?? []; },
        get Agents(): MJAIAgentEntityExtended[] { return snap()?.Agents ?? []; },
        get AgentTypes(): MJAIAgentTypeEntity[] { return snap()?.AgentTypes ?? []; },
        get AgentCategories(): MJAIAgentCategoryEntity[] { return snap()?.AgentCategories ?? []; },
        get AgentActions(): MJAIAgentActionEntity[] { return snap()?.AgentActions ?? []; },
        get AgentPrompts(): MJAIAgentPromptEntity[] { return snap()?.AgentPrompts ?? []; },
        get AgentRelationships(): MJAIAgentRelationshipEntity[] { return snap()?.AgentRelationships ?? []; },
        get AgentPermissions(): MJAIAgentPermissionEntity[] { return snap()?.AgentPermissions ?? []; },
        get AgentSkills(): MJAIAgentSkillEntity[] { return snap()?.AgentSkills ?? []; },
        get AgentConfigurations(): MJAIAgentConfigurationEntity[] { return snap()?.AgentConfigurations ?? []; },
        get AgentClientTools(): MJAIAgentClientToolEntity[] { return snap()?.AgentClientTools ?? []; },
        get ClientToolDefinitions(): MJAIClientToolDefinitionEntity[] { return snap()?.ClientToolDefinitions ?? []; },
        get Personas(): MJAIPersonaEntity[] { return snap()?.Personas ?? []; },
        get AgentPersonas(): MJAIAgentPersonaEntity[] { return snap()?.AgentPersonas ?? []; },
        get ScopedPromptParts(): MJScopedPromptPartEntity[] { return snap()?.ScopedPromptParts ?? []; },
        get ScopedPromptConfigs(): MJScopedPromptConfigEntity[] { return snap()?.ScopedPromptConfigs ?? []; },
        get AgentSteps(): MJAIAgentStepEntity[] { return snap()?.AgentSteps ?? []; },
        get AgentStepPaths(): MJAIAgentStepPathEntity[] { return snap()?.AgentStepPaths ?? []; },
        get Actions(): MJActionEntityExtended[] { return snap()?.Actions ?? []; },
        get ActionParams(): MJActionParamEntity[] { return snap()?.ActionParams ?? []; },
        get ActionsLoadedFromProvider(): boolean { return snap()?.ActionsLoadedFromProvider ?? false; },
        Config: async (forceRefresh?: boolean, user?: UserInfo) => {
            await EnsureProviderScopedAICatalog(provider, user ?? contextUser, forceRefresh === true);
        },
        GetAgentSteps: (agentId: string, status?: string) => snap()?.GetAgentSteps(agentId, status) ?? [],
        GetAgentStepByID: (stepId: string) => snap()?.GetAgentStepByID(stepId) ?? null,
        GetPathsFromStep: (stepId: string) => snap()?.GetPathsFromStep(stepId) ?? [],
        GetAgentInheritanceChain: (agentId: string) => snap()?.GetAgentInheritanceChain(agentId) ?? [],
        GetClientToolsForAgent: (agentId: string) => snap()?.GetClientToolsForAgent(agentId) ?? [],
        GetAgentConfigurationPresets: (agentId: string, activeOnly?: boolean) =>
            snap()?.GetAgentConfigurationPresets(agentId, activeOnly) ?? [],
        FindActiveAgentConfigurationPreset: (agentId: string, presetName: string) =>
            snap()?.FindActiveAgentConfigurationPreset(agentId, presetName),
        GetEffectiveModelConfiguration: (modelID: string, vendorModelVendorID?: string) =>
            snap()?.GetEffectiveModelConfiguration(modelID, vendorModelVendorID) ?? null,
        GetVendorPreferenceConfig: (configurationId?: string) => snap()?.GetVendorPreferenceConfig(configurationId) ?? null,
        GetStackedAdditionalInstructions: (agentId: string) => snap()?.GetStackedAdditionalInstructions(agentId) ?? [],
        ResolveAgentPersona: (agentId: string, options?: { preferredPersonaId?: string | null }) =>
            snap()?.ResolveAgentPersona(agentId, options) ?? null,
    };
}

/**
 * Loads provider-scoped `MJ: Actions` and `MJ: Action Params` directly from `provider` when
 * `ActionEngineBase.Instance` is bound to a different database connection (Astra R9-H2/H3, R10-H5, R12-M1).
 */
export async function EnsureProviderScopedActionCatalog(
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
    forceRefresh = false,
): Promise<void> {
    if (!provider || IsEngineBoundToProvider(ActionEngineBase.Instance, provider)) {
        return;
    }
    if (!forceRefresh && WasCatalogRefreshedInCurrentExecution('action', provider, contextUser) && getCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser)?.Loaded) {
        return;
    }
    return RunCoordinatedCatalogLoad('action', provider, contextUser, async () => {
        const generation = ++nextCatalogLoadGeneration;
        const hasActionsEntity = Boolean(provider.EntityByName?.('MJ: Actions'));
        if (!hasActionsEntity) {
            setCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser, { Loaded: true, Actions: [], ActionParams: [], LoadedFromProvider: false }, generation);
            MarkCatalogRefreshedInCurrentExecution('action', provider, contextUser);
            return;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const resultType: 'entity_object' | 'simple' = typeof (provider as { GetEntityObject?: unknown }).GetEntityObject === 'function' ? 'entity_object' : 'simple';
        const hasParamsEntity = Boolean(provider.EntityByName?.('MJ: Action Params'));
        const [res, paramsRes] = await Promise.all([
            rv.RunView<MJActionEntityExtended>({ EntityName: 'MJ: Actions', ResultType: resultType, IgnoreMaxRows: true, SkipTotalRowCount: true, BypassCache: true }, contextUser),
            hasParamsEntity
                ? rv.RunView<MJActionParamEntity>({ EntityName: 'MJ: Action Params', ResultType: resultType, IgnoreMaxRows: true, SkipTotalRowCount: true, BypassCache: true }, contextUser)
                : Promise.resolve({ Success: true, Results: [] as MJActionParamEntity[], ErrorMessage: '' }),
        ]);
        if (!res.Success || !paramsRes.Success) {
            deleteCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser);
            throw new Error(`EnsureProviderScopedActionCatalog: failed loading provider-scoped action metadata (${!res.Success ? (res.ErrorMessage ?? 'Actions failed') : (paramsRes.ErrorMessage ?? 'Action Params failed')}); refusing to cache incomplete catalog.`);
        }
        setCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser, {
            Loaded: true,
            Actions: Array.isArray(res.Results) ? res.Results : [],
            ActionParams: Array.isArray(paramsRes.Results) ? paramsRes.Results : [],
            LoadedFromProvider: true,
        }, generation);
        MarkCatalogRefreshedInCurrentExecution('action', provider, contextUser);
    });
}

export async function EnsureProviderScopedAICatalog(
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
    forceRefresh = false,
): Promise<CanonAIEngineCatalog> {
    if (!provider) {
        return AIEngine.Instance;
    }
    if (IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        if (!AIEngine.Instance.Loaded || forceRefresh) {
            await AIEngine.Instance.Config(forceRefresh, contextUser, provider);
        }
        await EnsureProviderScopedActionCatalog(provider, contextUser, forceRefresh);
        return AIEngine.Instance;
    }
    if (!forceRefresh && WasCatalogRefreshedInCurrentExecution('ai', provider, contextUser)) {
        const cached = getCachedForPrincipal('ai', providerCatalogCache, provider, contextUser);
        if (cached?.Loaded) {
            return cached;
        }
    }
    return RunCoordinatedCatalogLoad('ai', provider, contextUser, async () => {
        const generation = ++nextCatalogLoadGeneration;
        const rv = RunView.FromMetadataProvider(provider);
        const resultType: 'entity_object' | 'simple' = typeof (provider as { GetEntityObject?: unknown }).GetEntityObject === 'function' ? 'entity_object' : 'simple';
        const failedEntities: string[] = [];
        const loadEntity = async <T>(entityName: string): Promise<T[]> => {
            if (!provider.EntityByName?.(entityName)) return [];
            try {
                const res = await rv.RunView<T>({ EntityName: entityName, ResultType: resultType, IgnoreMaxRows: true, SkipTotalRowCount: true, BypassCache: true }, contextUser);
                if (!res.Success) { failedEntities.push(`${entityName} (${res.ErrorMessage ?? 'Success=false'})`); return []; }
                return Array.isArray(res.Results) ? res.Results : [];
            } catch (err: unknown) {
                failedEntities.push(`${entityName} (${err instanceof Error ? err.message : String(err)})`);
                return [];
            }
        };
        const hasActionsEntity = Boolean(provider.EntityByName?.('MJ: Actions'));
        const [
            prompts, promptModels, models, modelTypes, vendors, vendorTypeDefinitions, modelVendors,
            configurations, configurationParams, agents, agentTypes, agentCategories, agentActions,
            agentPrompts, agentRelationships, agentPermissions, agentSkills, agentConfigurations,
            agentClientTools, clientToolDefinitions, personas, agentPersonas,
            scopedPromptParts, scopedPromptConfigs, steps, paths, actions, actionParams,
        ] = await Promise.all([
            loadEntity<MJAIPromptEntityExtended>('MJ: AI Prompts'),
            loadEntity<MJAIPromptModelEntity>('MJ: AI Prompt Models'),
            loadEntity<MJAIModelEntityExtended>('MJ: AI Models'),
            loadEntity<MJAIModelTypeEntity>('MJ: AI Model Types'),
            loadEntity<MJAIVendorEntity>('MJ: AI Vendors'),
            loadEntity<MJAIVendorTypeDefinitionEntity>('MJ: AI Vendor Type Definitions'),
            loadEntity<MJAIModelVendorEntity>('MJ: AI Model Vendors'),
            loadEntity<MJAIConfigurationEntity>('MJ: AI Configurations'),
            loadEntity<MJAIConfigurationParamEntity>('MJ: AI Configuration Params'),
            loadEntity<MJAIAgentEntityExtended>('MJ: AI Agents'),
            loadEntity<MJAIAgentTypeEntity>('MJ: AI Agent Types'),
            loadEntity<MJAIAgentCategoryEntity>('MJ: AI Agent Categories'),
            loadEntity<MJAIAgentActionEntity>('MJ: AI Agent Actions'),
            loadEntity<MJAIAgentPromptEntity>('MJ: AI Agent Prompts'),
            loadEntity<MJAIAgentRelationshipEntity>('MJ: AI Agent Relationships'),
            loadEntity<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions'),
            loadEntity<MJAIAgentSkillEntity>('MJ: AI Agent Skills'),
            loadEntity<MJAIAgentConfigurationEntity>('MJ: AI Agent Configurations'),
            loadEntity<MJAIAgentClientToolEntity>('MJ: AI Agent Client Tools'),
            loadEntity<MJAIClientToolDefinitionEntity>('MJ: AI Client Tool Definitions'),
            loadEntity<MJAIPersonaEntity>('MJ: AI Personas'),
            loadEntity<MJAIAgentPersonaEntity>('MJ: AI Agent Personas'),
            loadEntity<MJScopedPromptPartEntity>('MJ: Scoped Prompt Parts'),
            loadEntity<MJScopedPromptConfigEntity>('MJ: Scoped Prompt Configs'),
            loadEntity<MJAIAgentStepEntity>('MJ: AI Agent Steps'),
            loadEntity<MJAIAgentStepPathEntity>('MJ: AI Agent Step Paths'),
            loadEntity<MJActionEntityExtended>('MJ: Actions'),
            loadEntity<MJActionParamEntity>('MJ: Action Params'),
        ]);
        if (failedEntities.length > 0) {
            deleteCachedForPrincipal('ai', providerCatalogCache, provider, contextUser);
            deleteCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser);
            throw new Error(`EnsureProviderScopedAICatalog: failed loading provider-scoped AI metadata (${failedEntities.join('; ')}); refusing to cache incomplete catalog.`);
        }
        const getInheritanceChain = (agentId: string): MJAIAgentEntity[] =>
            ResolveProviderScopedAgentInheritanceChain(agentId, agents);
        const snapshot: ProviderScopedAICatalogSnapshot = {
            Loaded: true, ProviderToUse: provider, Prompts: prompts, PromptModels: promptModels, Models: models, ModelTypes: modelTypes, Vendors: vendors, VendorTypeDefinitions: vendorTypeDefinitions, ModelVendors: modelVendors, Configurations: configurations, ConfigurationParams: configurationParams, Agents: agents, AgentTypes: agentTypes, AgentCategories: agentCategories, AgentActions: agentActions, AgentPrompts: agentPrompts, AgentRelationships: agentRelationships, AgentPermissions: agentPermissions, AgentSkills: agentSkills, AgentConfigurations: agentConfigurations, AgentClientTools: agentClientTools, ClientToolDefinitions: clientToolDefinitions, Personas: personas, AgentPersonas: agentPersonas, ScopedPromptParts: scopedPromptParts, ScopedPromptConfigs: scopedPromptConfigs, AgentSteps: steps, AgentStepPaths: paths, Actions: actions, ActionParams: actionParams, ActionsLoadedFromProvider: hasActionsEntity,
            Config: async (refresh?: boolean, user?: UserInfo) => { await EnsureProviderScopedAICatalog(provider, user ?? contextUser, refresh === true); },
            GetAgentSteps: (agentId: string, status?: string) => steps.filter((s) => UUIDsEqual(s.AgentID, agentId) && (!status || s.Status === status)),
            GetAgentStepByID: (stepId: string) => steps.find((s) => UUIDsEqual(s.ID, stepId)) ?? null,
            GetPathsFromStep: (stepId: string) => paths.filter((p) => UUIDsEqual(p.OriginStepID, stepId)),
            GetAgentInheritanceChain: getInheritanceChain,
            GetClientToolsForAgent: (agentId: string) =>
                ResolveSecondaryClientToolsForAgent(agentId, {
                    Agents: agents,
                    AgentClientTools: agentClientTools,
                    ClientToolDefinitions: clientToolDefinitions,
                    GetAgentInheritanceChain: getInheritanceChain,
                }),
            GetAgentConfigurationPresets: (agentId: string, activeOnly = true) =>
                ResolveSecondaryAgentConfigurationPresets(agentId, { AgentConfigurations: agentConfigurations }, activeOnly),
            FindActiveAgentConfigurationPreset: (agentId: string, presetName: string) =>
                FindSecondaryActiveAgentConfigurationPreset(agentId, presetName, { AgentConfigurations: agentConfigurations }),
            GetEffectiveModelConfiguration: (modelID: string, vendorModelVendorID?: string) =>
                ResolveProviderScopedEffectiveModelConfiguration({ Models: models, ModelTypes: modelTypes, Vendors: vendors, ModelVendors: modelVendors }, modelID, vendorModelVendorID),
            GetVendorPreferenceConfig: (configurationId?: string) =>
                ResolveProviderScopedVendorPreferenceConfig({ Configurations: configurations, ConfigurationParams: configurationParams }, configurationId),
            GetStackedAdditionalInstructions: (agentId: string) => ResolveProviderScopedStackedAdditionalInstructions(agentId, agents),
            ResolveAgentPersona: (agentId: string, options?: { preferredPersonaId?: string | null }) =>
                ResolveProviderScopedAgentPersona(agentId, { Agents: agents, Personas: personas, AgentPersonas: agentPersonas }, options),
        };
        setCachedForPrincipal('ai', providerCatalogCache, provider, contextUser, snapshot, generation);
        setCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser, { Loaded: true, Actions: actions, ActionParams: actionParams, LoadedFromProvider: hasActionsEntity }, generation);
        MarkCatalogRefreshedInCurrentExecution('ai', provider, contextUser);
        MarkCatalogRefreshedInCurrentExecution('action', provider, contextUser);
        return snapshot;
    });
}

/**
 * Refuses cross-database agent execution fail-closed whenever `provider` targets a different
 * database connection than the process-wide `AIEngine.Instance` singleton (matching
 * `MemoryManagerAgent`), because agent runtime subsystems (ACL checks, pre-execution RAG,
 * compaction, data preloading, PII policies, limits, and realtime sessions) bind to
 * process-wide engine singletons (Opus R15 Decision / Astra R15 H1–H4, M2).
 *
 * Single-database per-request providers sharing the same `InstanceConnectionString` pass cleanly.
 */
export function AssertSameDatabaseForAgentExecution(
    provider: IMetadataProvider | undefined,
    callerLabel: string,
): void {
    if (provider && !IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        throw new Error(
            `${callerLabel}: refusing cross-database agent execution while AIEngine singleton is bound to a different database provider.`,
        );
    }
}

/** Resolves the provider- and principal-scoped AI metadata catalog (Astra R4-H6 / R5-H3 / R10-H5 / R12-M1). */
export function GetProviderScopedAIEngine(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): CanonAIEngineCatalog {
    if (!provider || IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        return AIEngine.Instance;
    }
    return getCachedForPrincipal('ai', providerCatalogCache, provider, contextUser) ?? createLiveIsolatedCatalog(provider, contextUser);
}

/** Resolves the provider- and principal-scoped `MJ: AI Agent Types` catalog (Astra R8-M1 / R10-H5). */
export function GetProviderScopedAgentTypes(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): MJAIAgentTypeEntity[] {
    if (!provider || IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        return AIEngine.Instance.AgentTypes ?? [];
    }
    return GetProviderScopedAIEngine(provider, contextUser).AgentTypes ?? [];
}

/**
 * Resolves effective agent properties along the provider-scoped cascade without touching global
 * `AIEngine.Instance` on secondary providers (Astra R8-M1 / R9-M2 / R10-H5; Opus R10-L2).
 */
export function ResolveProviderScopedEffectiveAgentProperties(
    agent: Pick<MJAIAgentEntityExtended, 'TypeID' | 'DriverClass'> & Partial<MJAIAgentEntityExtended>,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): ProviderScopedEffectiveAgentProperties | null {
    if (!provider || IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        return typeof AIEngine.Instance?.ResolveEffectiveAgentProperties === 'function'
            ? AIEngine.Instance.ResolveEffectiveAgentProperties(agent as MJAIAgentEntityExtended)
            : null;
    }
    return ResolveProviderScopedEffectiveAgentCascade(
        agent as MJAIAgentEntityExtended,
        GetProviderScopedAIEngine(provider, contextUser),
    );
}

/** Resolves provider- and principal-scoped `MJ: Action Params` definitions (Astra R9-H3 / R10-H5 / R14-M4). */
export function GetProviderScopedActionParams(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): MJActionParamEntity[] {
    const globalParams = ActionEngineBase.Instance?.ActionParams ?? ActionEngineServer.Instance?.ActionParams ?? [];
    if (!provider || IsEngineBoundToProvider(ActionEngineBase.Instance, provider)) {
        return globalParams;
    }
    const actionSnap = getCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser);
    if (actionSnap?.Loaded) {
        return actionSnap.LoadedFromProvider ? actionSnap.ActionParams : [];
    }
    const snap = getCachedForPrincipal('ai', providerCatalogCache, provider, contextUser);
    if (snap?.Loaded) {
        return snap.ActionsLoadedFromProvider ? (snap.ActionParams ?? []) : [];
    }
    // Astra R14-M4: Never fall back to primary global action params on a secondary provider.
    return [];
}

/** Resolves provider- and principal-scoped `MJ: Actions` catalog (Astra R7-M1 / R8-H1 / R10-H5 / R14-M4). */
export function GetProviderScopedActions(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): MJActionEntityExtended[] {
    const serverActions = ActionEngineServer.Instance?.Actions;
    const baseActions = ActionEngineBase.Instance?.Actions;
    const globalActions = (serverActions && serverActions.length > 0 ? serverActions : baseActions) ?? serverActions ?? [];
    if (!provider || IsEngineBoundToProvider(ActionEngineBase.Instance, provider)) {
        return globalActions;
    }
    const actionSnap = getCachedForPrincipal('action', providerActionCatalogCache, provider, contextUser);
    if (actionSnap?.Loaded) {
        return actionSnap.LoadedFromProvider ? actionSnap.Actions : [];
    }
    const snap = getCachedForPrincipal('ai', providerCatalogCache, provider, contextUser);
    if (snap?.Loaded) {
        return snap.ActionsLoadedFromProvider ? (snap.Actions ?? []) : [];
    }
    // Astra R14-M4: Never fall back to primary global actions on a secondary provider, even if
    // the secondary provider lacks MJ: Actions entity metadata.
    return [];
}
