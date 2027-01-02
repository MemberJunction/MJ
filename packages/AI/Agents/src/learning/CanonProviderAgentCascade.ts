/**
 * @fileoverview Provider-scoped agent configuration cascade and effective agent-action
 * inheritance helpers for multi-database MJ deployments (Astra R9-M2 / R10-H4, Opus R10-L2).
 *
 * Isolates secondary database providers from process-wide `AIEngine.Instance` defaults and
 * action-inheritance tables so provider B evaluates `AgentType -> Category chain -> BaseAgent
 * chain -> Agent` and `MJ: AI Agent Actions` inheritance strictly from its own catalog.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    MJAIAgentActionEntity,
    MJAIAgentCategoryEntity,
    MJAIAgentEntity,
    MJAIAgentPersonaEntity,
    MJAIAgentPromptEntity,
    MJAIAgentTypeEntity,
    MJAIConfigurationEntity,
    MJAIConfigurationParamEntity,
    MJAIModelTypeEntity,
    MJAIModelVendorEntity,
    MJAIPersonaEntity,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import {
    ParseModelConfiguration,
    ParseVendorConfiguration,
    ResolveEffectiveModelConfiguration,
    type AIModelConfiguration,
} from '@memberjunction/ai';
import {
    BuildAgentTypeConfigurationFromLegacyFields,
    DeepMergeAgentConfigurations,
    DoesAgentAllowWidenFromBase,
    FoldRebaseAwareChain,
    ParseAgentConfiguration,
    ParseAgentHelperPlugins,
    type AgentHelperPluginEntry,
    type IAgentConfiguration,
    type MJAIAgentEntityExtended,
    type MJAIModelEntityExtended,
} from '@memberjunction/ai-core-plus';
import {
    ResolveVendorPreferenceFromChain,
    type EffectiveAgentPersona,
    type EffectiveAgentProperties,
    type ResolvedVendorPreferenceConfig,
    type StackedAdditionalInstruction,
} from '@memberjunction/ai-engine-base';
import { IndexByUUID, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ResolveProviderScopedPayloadPaths,
    ResolveProviderScopedPayloadScope,
} from './CanonProviderMemoryLoader';

/** Narrowed effective-agent property surface resolved by the provider-scoped cascade (Opus R10-L2, Astra R14-H3). */
export type ProviderScopedEffectiveAgentProperties = Omit<
    EffectiveAgentProperties,
    | 'PayloadSelfReadPaths'
    | 'PayloadSelfWritePaths'
    | 'StartingPayloadValidationSchemas'
    | 'FinalPayloadValidationSchemas'
>;

/** Minimal provider-scoped catalog slice required to evaluate an agent's effective properties. */
export interface ProviderScopedCascadeCatalog {
    readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
    readonly AgentTypes?: ReadonlyArray<MJAIAgentTypeEntity>;
    readonly AgentCategories?: ReadonlyArray<MJAIAgentCategoryEntity>;
}

const DEFAULT_NOTE_RETENTION_DAYS = 90; // SQL schema default DF_AIAgent_NoteRetentionDays
const DEFAULT_EXAMPLE_RETENTION_DAYS = 180; // SQL schema default DF_AIAgent_ExampleRetentionDays
const DEFAULT_MAX_NOTES_TO_INJECT = 5; // SQL schema default DF_AIAgent_MaxNotesToInject
const DEFAULT_MAX_EXAMPLES_TO_INJECT = 3; // SQL schema default DF_AIAgent_MaxExamplesToInject
const DEFAULT_FINAL_VALIDATION_RETRIES = 3; // SQL schema default DF_AIAgent_FinalPayloadValidationMaxRetries

const ISOLATION_STRICTNESS_RANK: Readonly<Record<string, number>> = {
    InProcess: 0,
    Worker: 1,
    Process: 2,
    Container: 3,
};
const SEARCH_SCOPE_ACCESS_RANK: Readonly<Record<string, number>> = {
    None: 0,
    Assigned: 1,
    All: 2,
};
const ARTIFACT_CREATION_MODE_RANK: Readonly<Record<string, number>> = {
    Never: 0,
    'System Only': 1,
    Always: 2,
};

function resolveInheritanceNodes(
    leaf: MJAIAgentEntityExtended,
    agents: ReadonlyArray<MJAIAgentEntity>,
): { readonly Nodes: MJAIAgentEntityExtended[]; readonly Complete: boolean } {
    const byId = IndexByUUID(agents, (a) => a.ID);
    const chain: MJAIAgentEntityExtended[] = [];
    const visited = new UUIDSet();
    let complete = true;
    let current: MJAIAgentEntityExtended | undefined = leaf;
    while (current) {
        if (current.ID) {
            if (visited.Has(current.ID)) {
                complete = false;
                break;
            }
            visited.Add(current.ID);
        }
        chain.unshift(current);
        const baseId = current.BaseAgentID?.trim();
        if (!baseId) {
            break;
        }
        const parent = byId.Get(baseId) as MJAIAgentEntityExtended | undefined;
        if (!parent) {
            complete = false;
            break;
        }
        current = parent;
    }
    return { Nodes: chain, Complete: complete };
}

function resolveCategoryChain(
    categoryId: string,
    categoriesById: ReturnType<typeof IndexByUUID<MJAIAgentCategoryEntity>>,
): MJAIAgentCategoryEntity[] {
    const chain: MJAIAgentCategoryEntity[] = [];
    const visited = new UUIDSet();
    let currentId: string | null | undefined = categoryId;
    while (currentId) {
        if (visited.Has(currentId)) {
            break;
        }
        visited.Add(currentId);
        const cat = categoriesById.Get(currentId);
        if (!cat) {
            break;
        }
        chain.unshift(cat);
        currentId = cat.ParentID;
    }
    return chain;
}

/**
 * Evaluates an agent's effective configuration cascade (`AgentType -> Category chain ->
 * BaseAgent chain -> Agent`) exclusively from `catalog` without touching global `AIEngine.Instance`
 * (Astra R9-M1 / R9-M2; Opus R10-L2).
 */
export function ResolveProviderScopedEffectiveAgentCascade(
    agent: MJAIAgentEntityExtended,
    catalog: ProviderScopedCascadeCatalog,
): ProviderScopedEffectiveAgentProperties {
    const { Nodes: nodes, Complete: isCompleteChain } = resolveInheritanceNodes(agent, catalog.Agents ?? []);
    const nodeConfigs: Array<IAgentConfiguration | null> = nodes.map((n) => ParseAgentConfiguration(n.Configuration));
    const canWidenAt = (idx: number): boolean => idx > 0 && nodeConfigs[idx]?.allowWidenFromBase === true;

    const nearestNonNull = <T>(
        picker: (a: MJAIAgentEntityExtended, cfg: IAgentConfiguration | null) => T | null | undefined,
    ): T | null => {
        for (let i = nodes.length - 1; i >= 0; i--) {
            const v = picker(nodes[i], nodeConfigs[i]);
            if (v !== null && v !== undefined && (typeof v !== 'string' || v.trim().length > 0)) {
                return v;
            }
        }
        return null;
    };

    const effectiveTypeId = nearestNonNull((a) => a.TypeID);
    const effectiveDriverClass = nearestNonNull((a) => a.DriverClass);
    const agentTypes = catalog.AgentTypes ?? [];
    const agentType = effectiveTypeId ? agentTypes.find((at) => UUIDsEqual(at.ID, effectiveTypeId)) : undefined;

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

    const categoriesById = IndexByUUID(catalog.AgentCategories ?? [], (c) => c.ID);
    const orderedCatEntries: Array<{ id: string; json: IAgentConfiguration }> = [];
    for (const node of nodes) {
        if (!node.CategoryID) continue;
        for (const cat of resolveCategoryChain(node.CategoryID, categoriesById)) {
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

    const resolveOverridableBoolean = (
        jsonPicker: (cfg: IAgentConfiguration | null) => boolean | null | undefined,
        legacyPicker: (a: MJAIAgentEntityExtended) => boolean | null | undefined,
        dbDefault: boolean,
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

    const resolveRebaseNarrowBoolean = (
        jsonPicker: (cfg: IAgentConfiguration | null) => boolean | null | undefined,
        legacyPicker: (a: MJAIAgentEntityExtended) => boolean | null | undefined,
        sqlDefault: boolean,
        fallback: boolean,
    ): boolean => {
        let seed: boolean | null = null;
        const foldAnd = (acc: boolean | null, val: boolean | null | undefined): boolean | null =>
            typeof val !== 'boolean' ? acc : acc === null ? val : acc && val;
        for (const layer of orderedDefaultLayers) {
            seed = foldAnd(seed, jsonPicker(layer));
        }
        if (nodes.length > 0) {
            const exp0 = jsonPicker(nodeConfigs[0]);
            const leg0 = legacyPicker(nodes[0]);
            seed = foldAnd(seed, typeof exp0 === 'boolean' && typeof leg0 === 'boolean' ? exp0 && leg0 : exp0 ?? leg0);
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
                if (typeof explicit === 'boolean' && typeof legacy === 'boolean') return explicit && legacy;
                if (typeof explicit === 'boolean') return explicit;
                if (typeof legacy === 'boolean') {
                    if (sqlDefault === false && legacy === false) {
                        const isDerived = Boolean(node.BaseAgentID) && (node.InstantiationMode ?? 'None') === 'None';
                        return isDerived ? undefined : false;
                    }
                    return legacy !== sqlDefault ? legacy : undefined;
                }
                return undefined;
            },
            Narrow: (acc, next) => foldAnd(acc, next),
        });
        return resolved ?? fallback;
    };

    const resolveRebaseMinCeiling = (
        jsonPicker: (cfg: IAgentConfiguration | null) => number | null | undefined,
        legacyPicker: (a: MJAIAgentEntityExtended) => number | null | undefined,
        sqlDefault: number | null,
    ): number | null => {
        const minFinite = (a: number | null, b: number | null | undefined): number | null =>
            typeof b !== 'number' || !Number.isFinite(b) ? a : a === null ? b : Math.min(a, b);
        let seed: number | null = null;
        for (const layer of orderedDefaultLayers) {
            seed = minFinite(seed, jsonPicker(layer));
        }
        if (nodes.length > 0) {
            const exp0 = jsonPicker(nodeConfigs[0]);
            const leg0 = legacyPicker(nodes[0]);
            const leg0Eff =
                exp0 === undefined && sqlDefault !== null && leg0 === sqlDefault && seed !== null ? null : leg0;
            seed = minFinite(minFinite(seed, exp0), leg0Eff);
        }
        return FoldRebaseAwareChain<MJAIAgentEntityExtended, number | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seed,
            GetNodeValue: (node, cfg, idx) => {
                const explicit = jsonPicker(cfg);
                const legacy = legacyPicker(node);
                if (canWidenAt(idx)) {
                    if (explicit === null) return null;
                    if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
                    return typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault
                        ? legacy
                        : undefined;
                }
                if (typeof explicit === 'number' && Number.isFinite(explicit)) {
                    return typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault
                        ? Math.min(explicit, legacy)
                        : explicit;
                }
                return typeof legacy === 'number' && Number.isFinite(legacy) && legacy !== sqlDefault
                    ? legacy
                    : undefined;
            },
            Narrow: (acc, next) => minFinite(acc, next),
        });
    };

    const effectiveInjectNotes = resolveOverridableBoolean(
        (cfg) => cfg?.memory?.injectNotes,
        (a) => a.InjectNotes,
        true,
    );
    const effectiveInjectExamples = resolveOverridableBoolean(
        (cfg) => cfg?.memory?.injectExamples,
        (a) => a.InjectExamples,
        false,
    );
    const effectiveAllowMemoryWrite = resolveRebaseNarrowBoolean(
        (cfg) => cfg?.memory?.allowMemoryWrite,
        (a) => a.AllowMemoryWrite,
        true,
        true,
    );
    const effectiveNoteRetentionDays = resolveRebaseMinCeiling(
        (cfg) => cfg?.memory?.noteRetentionDays,
        (a) => a.NoteRetentionDays,
        DEFAULT_NOTE_RETENTION_DAYS,
    );
    const effectiveExampleRetentionDays = resolveRebaseMinCeiling(
        (cfg) => cfg?.memory?.exampleRetentionDays,
        (a) => a.ExampleRetentionDays,
        DEFAULT_EXAMPLE_RETENTION_DAYS,
    );
    const seedAutoArchive: boolean = (() => {
        if (nodes.length > 0) {
            const exp0 = nodeConfigs[0]?.memory?.autoArchiveEnabled;
            if (typeof exp0 === 'boolean') return exp0;
            const leg0 = nodes[0].AutoArchiveEnabled;
            if (typeof leg0 === 'boolean' && leg0 !== true) return leg0;
        }
        return typeof defaultsLayer.memory?.autoArchiveEnabled === 'boolean'
            ? defaultsLayer.memory.autoArchiveEnabled
            : true;
    })();
    const hasFiniteRetention = effectiveNoteRetentionDays !== null || effectiveExampleRetentionDays !== null;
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

    let mergedConfiguration: IAgentConfiguration = DeepMergeAgentConfigurations({}, defaultsLayer);
    for (const cfg of nodeConfigs) {
        if (cfg) {
            mergedConfiguration = DeepMergeAgentConfigurations(mergedConfiguration, cfg);
        }
    }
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

    // Opus R11-L2: Port narrow-only rules matching BaseAIEngine.ResolveEffectiveAgentProperties.
    let effectiveIsolation: MJAIAgentEntity['Isolation'] = 'InProcess';
    for (const node of nodes) {
        const iso = node.Isolation;
        if (iso && (ISOLATION_STRICTNESS_RANK[iso] ?? 0) > (ISOLATION_STRICTNESS_RANK[effectiveIsolation] ?? 0)) {
            effectiveIsolation = iso;
        }
    }
    const seedRequirePlanMode =
        orderedDefaultLayers.some((l) => l.execution?.requirePlanMode === true) ||
        (nodes.length > 0 && (nodeConfigs[0]?.execution?.requirePlanMode === true || nodes[0].RequirePlanMode === true));
    const effectiveRequirePlanMode = FoldRebaseAwareChain<MJAIAgentEntityExtended, boolean>({
        Nodes: nodes,
        NodeConfigs: nodeConfigs,
        Seed: seedRequirePlanMode,
        GetNodeValue: (node, cfg, idx) => {
            const explicit = cfg?.execution?.requirePlanMode;
            const legacy = node.RequirePlanMode;
            if (idx > 0 && DoesAgentAllowWidenFromBase(node.Configuration)) {
                if (typeof explicit === 'boolean') return explicit;
                return legacy === true ? true : undefined;
            }
            if (explicit === true || legacy === true) return true;
            return typeof explicit === 'boolean' ? explicit : undefined;
        },
        Narrow: (acc, next) => acc || next,
    });
    const narrowByRank = <T extends string>(
        acc: T | null,
        val: T | null | undefined,
        ranks: Readonly<Record<string, number>>,
    ): T | null => {
        if (val == null) return acc;
        if (acc === null || (ranks[val] ?? 0) < (ranks[acc] ?? 0)) return val;
        return acc;
    };
    let seedSearchScope: MJAIAgentEntity['SearchScopeAccess'] | null = null;
    for (const layer of orderedDefaultLayers) {
        seedSearchScope = narrowByRank(seedSearchScope, layer.scope?.searchScopeAccess, SEARCH_SCOPE_ACCESS_RANK);
    }
    const effectiveSearchScopeAccess: MJAIAgentEntity['SearchScopeAccess'] =
        FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['SearchScopeAccess'] | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedSearchScope,
            StartIndex: 0,
            GetNodeValue: (node, cfg, idx) => {
                const exp = cfg?.scope?.searchScopeAccess ?? null;
                const leg = node.SearchScopeAccess ?? null;
                if (idx > 0 && DoesAgentAllowWidenFromBase(node.Configuration)) {
                    return exp ?? (leg && leg !== 'None' ? leg : undefined);
                }
                if (exp != null && leg != null) {
                    return (SEARCH_SCOPE_ACCESS_RANK[leg] ?? 0) < (SEARCH_SCOPE_ACCESS_RANK[exp] ?? 0) ? leg : exp;
                }
                if (exp != null) return exp;
                const isDerivedNonInst = Boolean(node.BaseAgentID) && (node.InstantiationMode ?? 'None') === 'None';
                return leg != null && (leg !== 'None' || !isDerivedNonInst) ? leg : undefined;
            },
            Narrow: (acc, next) => narrowByRank(acc, next, SEARCH_SCOPE_ACCESS_RANK),
        }) ?? 'None';
    let seedArtifactMode: MJAIAgentEntity['ArtifactCreationMode'] | null = null;
    for (const layer of orderedDefaultLayers) {
        seedArtifactMode = narrowByRank(seedArtifactMode, layer.artifacts?.creationMode, ARTIFACT_CREATION_MODE_RANK);
    }
    const effectiveArtifactCreationMode: MJAIAgentEntity['ArtifactCreationMode'] =
        FoldRebaseAwareChain<MJAIAgentEntityExtended, MJAIAgentEntity['ArtifactCreationMode'] | null>({
            Nodes: nodes,
            NodeConfigs: nodeConfigs,
            Seed: seedArtifactMode,
            StartIndex: 0,
            GetNodeValue: (node, cfg, idx) => {
                const exp = cfg?.artifacts?.creationMode ?? null;
                const leg = node.ArtifactCreationMode ?? null;
                if (idx > 0 && DoesAgentAllowWidenFromBase(node.Configuration)) {
                    return exp ?? (leg && leg !== 'Always' ? leg : undefined);
                }
                if (exp != null && leg != null) {
                    return (ARTIFACT_CREATION_MODE_RANK[leg] ?? 2) < (ARTIFACT_CREATION_MODE_RANK[exp] ?? 2) ? leg : exp;
                }
                if (exp != null) return exp;
                return leg != null && (leg !== 'Always' || idx === 0) ? leg : undefined;
            },
            Narrow: (acc, next) => narrowByRank(acc, next, ARTIFACT_CREATION_MODE_RANK),
        }) ?? 'Always';

    return {
        TypeID: effectiveTypeId,
        DriverClass: effectiveDriverClass,
        ModelSelectionMode:
            mergedConfiguration.execution?.modelSelectionMode ??
            nearestNonNull((a) => a.ModelSelectionMode) ??
            'Agent Type',
        Isolation: effectiveIsolation,
        ContextWindowMaxTokens: nearestNonNull((a, cfg) => cfg?.contextWindow?.maxTokens ?? a.ContextWindowMaxTokens),
        CompactionTriggerPercent: nearestNonNull((a) => a.CompactionTriggerPercent),
        CompactionTargetPercent: nearestNonNull((a) => a.CompactionTargetPercent),
        ConversationSummaryPromptID: nearestNonNull((a) => a.ConversationSummaryPromptID),
        EnableContextCompression: resolveOverridableBoolean(
            (cfg) => cfg?.contextWindow?.enableCompression,
            (a) => a.EnableContextCompression,
            false,
        ),
        ContextCompressionMessageThreshold: nearestNonNull((a) => a.ContextCompressionMessageThreshold),
        ContextCompressionPromptID: nearestNonNull((a) => a.ContextCompressionPromptID),
        ContextCompressionMessageRetentionCount: nearestNonNull((a) => a.ContextCompressionMessageRetentionCount),
        RerankerConfiguration: nearestNonNull((a) => a.RerankerConfiguration),
        ScopeConfig: nearestNonNull((a) => a.ScopeConfig),
        DefaultPromptEffortLevel: nearestNonNull((a) => a.DefaultPromptEffortLevel),
        ChatHandlingOption:
            mergedConfiguration.execution?.chatHandlingOption ??
            nearestNonNull((a) => a.ChatHandlingOption) ??
            'Success',
        DefaultArtifactTypeID: nearestNonNull((a, cfg) => cfg?.artifacts?.defaultArtifactTypeID ?? a.DefaultArtifactTypeID),
        ArtifactCreationMode: effectiveArtifactCreationMode,
        DeclareActionsAsNativeTools: resolveOverridableBoolean(
            (cfg) => cfg?.execution?.declareActionsAsNativeTools,
            (a) => a.DeclareActionsAsNativeTools,
            true,
        ),
        SupportsPlanMode: resolveRebaseNarrowBoolean(
            (cfg) => cfg?.execution?.supportsPlanMode,
            (a) => a.SupportsPlanMode,
            true,
            true,
        ),
        RequirePlanMode: effectiveRequirePlanMode,
        AcceptsSkills: nearestNonNull((a) => a.AcceptsSkills) ?? 'None',
        SkillActivationMode:
            mergedConfiguration.skills?.activationMode ??
            nearestNonNull((a) => a.SkillActivationMode) ??
            'RequestedOnly',
        SearchScopeAccess: effectiveSearchScopeAccess,
        AllowMemoryWrite: effectiveAllowMemoryWrite,
        InjectNotes: effectiveInjectNotes,
        MaxNotesToInject: resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.maxNotesToInject,
            (a) => a.MaxNotesToInject,
            DEFAULT_MAX_NOTES_TO_INJECT,
        ),
        NoteInjectionStrategy:
            mergedConfiguration.memory?.noteInjectionStrategy ??
            nearestNonNull((a) => a.NoteInjectionStrategy) ??
            'Relevant',
        InjectExamples: effectiveInjectExamples,
        MaxExamplesToInject: resolveRebaseMinCeiling(
            (cfg) => cfg?.memory?.maxExamplesToInject,
            (a) => a.MaxExamplesToInject,
            DEFAULT_MAX_EXAMPLES_TO_INJECT,
        ),
        ExampleInjectionStrategy:
            mergedConfiguration.memory?.exampleInjectionStrategy ??
            nearestNonNull((a) => a.ExampleInjectionStrategy) ??
            'Semantic',
        NoteRetentionDays: effectiveNoteRetentionDays,
        ExampleRetentionDays: effectiveExampleRetentionDays,
        AutoArchiveEnabled: effectiveAutoArchive,
        PayloadDownstreamPaths:
            ResolveProviderScopedPayloadPaths(nodes, nodeConfigs, orderedDefaultLayers, isCompleteChain, (cfg) => cfg?.payload?.downstreamPaths, (a) => a.PayloadDownstreamPaths, true) ?? ['*'],
        PayloadUpstreamPaths:
            ResolveProviderScopedPayloadPaths(nodes, nodeConfigs, orderedDefaultLayers, isCompleteChain, (cfg) => cfg?.payload?.upstreamPaths, (a) => a.PayloadUpstreamPaths, true) ?? ['*'],
        PayloadScope: ResolveProviderScopedPayloadScope(nodes, nodeConfigs, orderedDefaultLayers),
        StartingPayloadValidation: nearestNonNull((a) => a.StartingPayloadValidation),
        StartingPayloadValidationMode:
            mergedConfiguration.payload?.startingValidationMode ??
            nearestNonNull((a) => a.StartingPayloadValidationMode) ??
            'Warn',
        FinalPayloadValidation: nearestNonNull((a) => a.FinalPayloadValidation),
        FinalPayloadValidationMode:
            mergedConfiguration.payload?.finalValidationMode ??
            nearestNonNull((a) => a.FinalPayloadValidationMode) ??
            'Warn',
        FinalPayloadValidationMaxRetries:
            resolveRebaseMinCeiling(
                (cfg) => cfg?.payload?.finalValidationMaxRetries,
                (a) => a.FinalPayloadValidationMaxRetries,
                DEFAULT_FINAL_VALIDATION_RETRIES,
            ) ?? DEFAULT_FINAL_VALIDATION_RETRIES,
        ExecutionMode:
            mergedConfiguration.subAgentExecution?.mode ??
            nearestNonNull((a) => a.ExecutionMode) ??
            'Sequential',
        MinExecutionsPerRun: nearestNonNull((a) => a.MinExecutionsPerRun),
        MaxExecutionsPerRun: resolveRebaseMinCeiling(
            (cfg) => cfg?.subAgentExecution?.maxExecutionsPerRun,
            (a) => a.MaxExecutionsPerRun,
            null,
        ),
        MaxSubAgentConsultRounds: nearestNonNull((a) => a.MaxSubAgentConsultRounds),
        MessageMode:
            mergedConfiguration.attachments?.messageMode ??
            nearestNonNull((a) => a.MessageMode) ??
            'None',
        MaxMessages: nearestNonNull((a) => a.MaxMessages),
        AttachmentRootPath: nearestNonNull((a) => a.AttachmentRootPath),
        InlineStorageThresholdBytes: nearestNonNull((a) => a.InlineStorageThresholdBytes),
        AcceptUnregisteredFiles: resolveRebaseNarrowBoolean(
            (cfg) => cfg?.attachments?.acceptUnregisteredFiles,
            (a) => a.AcceptUnregisteredFiles,
            false,
            false,
        ),
        AllowEphemeralClientTools: resolveRebaseNarrowBoolean(
            (cfg) => cfg?.clientTools?.allowEphemeral,
            (a) => a.AllowEphemeralClientTools,
            true,
            true,
        ),
        RecordingDefault:
            mergedConfiguration.recording?.defaultMode ??
            nearestNonNull((a) => a.RecordingDefault) ??
            'None',
        LogoURL: nearestNonNull((a) => a.LogoURL),
        IconClass: nearestNonNull((a) => a.IconClass),
        TypeConfiguration: nearestNonNull((a) => a.TypeConfiguration),
        AgentTypePromptParams: nearestNonNull((a) => a.AgentTypePromptParams),
        Configuration: mergedConfiguration,
        HelperPlugins: helperPlugins,
        PrivacyRequirementIDs: nodes
            .map((n) => n.PrivacyRequirementID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    };
}

/**
 * Resolves effective `MJ: AI Agent Actions` along the full `BaseAgentID` inheritance chain using
 * provider-scoped `Agents` and `AgentActions` — matching `BaseAIEngine.GetEffectiveAgentActions`
 * (inherited grants, descendant vetoes, per-item bound narrowing, and `allowWidenFromBase`, Astra R10-H4).
 */
export function ResolveProviderScopedEffectiveAgentActions(
    agentId: string,
    catalog: {
        readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
        readonly AgentActions?: ReadonlyArray<MJAIAgentActionEntity>;
    },
): MJAIAgentActionEntity[] {
    const trimmedId = agentId?.trim();
    if (!trimmedId) {
        return [];
    }
    const agents = catalog.Agents ?? [];
    const byId = IndexByUUID(agents, (a) => a.ID);
    const leaf = byId.Get(trimmedId) as MJAIAgentEntityExtended | undefined;
    const resolved = leaf ? resolveInheritanceNodes(leaf, agents) : { Nodes: [], Complete: false };
    if (leaf && !resolved.Complete) {
        return [];
    }
    const chain = resolved.Nodes;
    const nodes: Array<{ id: string; canWiden: boolean }> =
        chain.length > 0
            ? chain.map((a, idx) => ({
                  id: a.ID,
                  canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
              }))
            : [{ id: trimmedId, canWiden: false }];

    const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
    const actionsByAgentId = new Map<string, MJAIAgentActionEntity[]>();
    for (const aa of catalog.AgentActions ?? []) {
        if (aa.AgentID && chainIdSet.Has(aa.AgentID)) {
            const key = NormalizeUUID(aa.AgentID);
            const list = actionsByAgentId.get(key);
            if (list) list.push(aa);
            else actionsByAgentId.set(key, [aa]);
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
            const narrowed = Object.create(row) as MJAIAgentActionEntity;
            Object.defineProperty(narrowed, 'MaxExecutionsPerRun', {
                value: minNullable(prev.MaxExecutionsPerRun, row.MaxExecutionsPerRun),
                enumerable: true,
                configurable: true,
            });
            Object.defineProperty(narrowed, 'ResultExpirationTurns', {
                value: minNullable(prev.ResultExpirationTurns, row.ResultExpirationTurns),
                enumerable: true,
                configurable: true,
            });
            Object.defineProperty(narrowed, 'MinExecutionsPerRun', {
                value: maxNullable(prev.MinExecutionsPerRun, row.MinExecutionsPerRun),
                enumerable: true,
                configurable: true,
            });
            effectiveByActionId.set(normActionId, narrowed);
        }
    }
    return Array.from(effectiveByActionId.values());
}

/**
 * Resolves effective `MJ: AI Agent Prompts` along the `BaseAgentID` chain from a secondary
 * provider catalog, matching `BaseAIEngine.GetEffectiveAgentPrompts` (Opus R11-L3).
 */
export function ResolveProviderScopedEffectiveAgentPrompts(
    agentId: string,
    catalog: {
        readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
        readonly AgentPrompts?: ReadonlyArray<MJAIAgentPromptEntity>;
    },
    status: string = 'Active',
): MJAIAgentPromptEntity[] {
    const trimmedId = agentId?.trim();
    if (!trimmedId) {
        return [];
    }
    const agents = catalog.Agents ?? [];
    const byId = IndexByUUID(agents, (a) => a.ID);
    const leaf = byId.Get(trimmedId) as MJAIAgentEntityExtended | undefined;
    const resolved = leaf ? resolveInheritanceNodes(leaf, agents) : { Nodes: [], Complete: false };
    if (leaf && !resolved.Complete) {
        return [];
    }
    const chain = resolved.Nodes;
    const idsFromLeaf = chain.length > 0 ? [...chain].reverse().map((a) => a.ID) : [trimmedId];
    const promptsByAgentId = new Map<string, MJAIAgentPromptEntity[]>();
    for (const ap of catalog.AgentPrompts ?? []) {
        if (!ap.AgentID || (status && ap.Status !== status)) {
            continue;
        }
        const key = NormalizeUUID(ap.AgentID);
        const list = promptsByAgentId.get(key);
        if (list) {
            list.push(ap);
        } else {
            promptsByAgentId.set(key, [ap]);
        }
    }
    for (const candidateId of idsFromLeaf) {
        const direct = promptsByAgentId.get(NormalizeUUID(candidateId));
        if (direct && direct.length > 0) {
            return [...direct].sort((a, b) => (a.ExecutionOrder ?? 0) - (b.ExecutionOrder ?? 0));
        }
    }
    return [];
}

/**
 * Resolves the root-to-leaf `BaseAgentID` inheritance chain for `agentId` strictly from
 * provider-scoped `agents` (cycle-guarded, Astra R12-M3 / Opus R12-M2).
 */
export function ResolveProviderScopedAgentInheritanceChain(
    agentId: string,
    agents: ReadonlyArray<MJAIAgentEntity>,
): MJAIAgentEntity[] {
    const trimmedId = agentId?.trim();
    if (!trimmedId) {
        return [];
    }
    const byId = IndexByUUID(agents, (a) => a.ID);
    const leaf = byId.Get(trimmedId) as MJAIAgentEntityExtended | undefined;
    if (!leaf) {
        return [];
    }
    const resolved = resolveInheritanceNodes(leaf, agents);
    return resolved.Complete ? resolved.Nodes : [];
}

/**
 * Collects non-empty `AdditionalInstructions` stacked down the `BaseAgentID` chain strictly from
 * provider-scoped `agents`, matching `BaseAIEngine.GetStackedAdditionalInstructions` (Astra R12-H9).
 */
export function ResolveProviderScopedStackedAdditionalInstructions(
    agentId: string,
    agents: ReadonlyArray<MJAIAgentEntity>,
): StackedAdditionalInstruction[] {
    const chain = ResolveProviderScopedAgentInheritanceChain(agentId, agents);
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

/**
 * Resolves the effective `AIModelConfiguration` (`ModelType -> Model -> Vendor -> ModelVendor`)
 * strictly from a provider-scoped catalog without reading global `AIEngine.Instance` (Astra R12-H9).
 */
export function ResolveProviderScopedEffectiveModelConfiguration(
    catalog: {
        readonly Models?: ReadonlyArray<MJAIModelEntityExtended>;
        readonly ModelTypes?: ReadonlyArray<MJAIModelTypeEntity>;
        readonly Vendors?: ReadonlyArray<MJAIVendorEntity>;
        readonly ModelVendors?: ReadonlyArray<MJAIModelVendorEntity>;
    },
    modelID: string,
    vendorModelVendorID?: string,
): AIModelConfiguration | null {
    const model = (catalog.Models ?? []).find((m) => UUIDsEqual(m.ID, modelID));
    if (!model) {
        return null;
    }
    const modelType = model.AIModelTypeID
        ? (catalog.ModelTypes ?? []).find((mt) => UUIDsEqual(mt.ID, model.AIModelTypeID))
        : undefined;
    const modelVendor = vendorModelVendorID
        ? (catalog.ModelVendors ?? []).find(
              (mv) => UUIDsEqual(mv.ModelID, model.ID) && UUIDsEqual(mv.ID, vendorModelVendorID),
          )
        : undefined;
    const vendor = modelVendor?.VendorID
        ? (catalog.Vendors ?? []).find((v) => UUIDsEqual(v.ID, modelVendor.VendorID))
        : undefined;
    return ResolveEffectiveModelConfiguration(
        ParseModelConfiguration(modelType?.ModelConfiguration),
        ParseModelConfiguration(model.ModelConfiguration),
        ParseVendorConfiguration(vendor?.Configuration)?.ModelDefaults,
        ParseModelConfiguration(modelVendor?.ModelConfiguration),
    );
}

/**
 * Resolves effective vendor-preference configuration (`VendorPreferenceOrder`,
 * `VendorPreferenceMode`, `OverridePinnedVendors`) along the `Configurations` `ParentID` chain
 * strictly from a provider-scoped catalog (Opus R12-L14).
 */
export function ResolveProviderScopedVendorPreferenceConfig(
    catalog: {
        readonly Configurations?: ReadonlyArray<MJAIConfigurationEntity>;
        readonly ConfigurationParams?: ReadonlyArray<MJAIConfigurationParamEntity>;
    },
    configurationId?: string | null,
): ResolvedVendorPreferenceConfig | null {
    const trimmed = configurationId?.trim();
    if (!trimmed) {
        return null;
    }
    const configsById = IndexByUUID(catalog.Configurations ?? [], (c) => c.ID);
    const chain: MJAIConfigurationEntity[] = [];
    const visited = new UUIDSet();
    let curId: string | null | undefined = trimmed;
    while (curId) {
        if (visited.Has(curId)) {
            break;
        }
        visited.Add(curId);
        const cfg = configsById.Get(curId);
        if (!cfg) {
            break;
        }
        chain.push(cfg);
        curId = cfg.ParentID;
    }
    if (chain.length === 0) {
        return null;
    }
    const params = catalog.ConfigurationParams ?? [];
    return ResolveVendorPreferenceFromChain(chain, (cfgId, paramName) => {
        const lower = paramName.trim().toLowerCase();
        return params.find(
            (p) => UUIDsEqual(p.ConfigurationID, cfgId) && (p.Name ?? '').trim().toLowerCase() === lower,
        );
    });
}

/**
 * Resolves an agent's persona strictly from provider-scoped `Agents`, `Personas`, and
 * `AgentPersonas` without reading global `AIEngine.Instance` (Astra R12-H9).
 */
export function ResolveProviderScopedAgentPersona(
    agentId: string,
    catalog: {
        readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
        readonly Personas?: ReadonlyArray<MJAIPersonaEntity>;
        readonly AgentPersonas?: ReadonlyArray<MJAIAgentPersonaEntity>;
    },
    options?: { readonly preferredPersonaId?: string | null },
): EffectiveAgentPersona | null {
    const personas = catalog.Personas ?? [];
    const agentPersonaRows = catalog.AgentPersonas ?? [];
    if (personas.length === 0) {
        return null;
    }
    const personasById = IndexByUUID(personas, (p) => p.ID);
    const chain = ResolveProviderScopedAgentInheritanceChain(agentId, catalog.Agents ?? []);
    const idsFromLeaf = chain.length > 0 ? [...chain].reverse().map((a) => a.ID) : [agentId];

    const agentPersonasByAgentId = new UUIDMap<MJAIAgentPersonaEntity[]>();
    for (const ap of agentPersonaRows) {
        if (!ap.AgentID) {
            continue;
        }
        const bucket = agentPersonasByAgentId.Get(ap.AgentID);
        if (bucket) {
            bucket.push(ap);
        } else {
            agentPersonasByAgentId.Set(ap.AgentID, [ap]);
        }
    }
    const resolvedAgentPersonas: Array<{ Persona: MJAIPersonaEntity; AgentPersona: MJAIAgentPersonaEntity }> = [];
    for (const candidateId of idsFromLeaf) {
        const direct = [...(agentPersonasByAgentId.Get(candidateId) ?? [])].sort(
            (a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0),
        );
        for (const ap of direct) {
            const p = personasById.Get(ap.PersonaID);
            if (p && p.IsActive) {
                resolvedAgentPersonas.push({ Persona: p, AgentPersona: ap });
            }
        }
        if (resolvedAgentPersonas.length > 0) {
            break;
        }
    }

    let chosenPersona: MJAIPersonaEntity | null = null;
    let chosenAgentPersona: MJAIAgentPersonaEntity | undefined;
    if (options?.preferredPersonaId) {
        const matchedAP = resolvedAgentPersonas.find((ap) => UUIDsEqual(ap.Persona.ID, options.preferredPersonaId!));
        if (matchedAP) {
            chosenPersona = matchedAP.Persona;
            chosenAgentPersona = matchedAP.AgentPersona;
        } else {
            const directPersona = personasById.Get(options.preferredPersonaId);
            if (directPersona && directPersona.IsActive) {
                chosenPersona = directPersona;
                chosenAgentPersona =
                    resolvedAgentPersonas.find((ap) => ap.AgentPersona.IsDefault)?.AgentPersona ??
                    resolvedAgentPersonas[0]?.AgentPersona;
            }
        }
    }
    if (!chosenPersona && resolvedAgentPersonas.length > 0) {
        const selected = resolvedAgentPersonas.find((ap) => ap.AgentPersona.IsDefault) ?? resolvedAgentPersonas[0];
        chosenPersona = selected.Persona;
        chosenAgentPersona = selected.AgentPersona;
    }
    if (!chosenPersona) {
        return null;
    }
    let overrideTone: string | null = null;
    let overrideSpeakingStyle: string | null = null;
    const rawStyle = (chosenAgentPersona as { readonly StyleOverrideObject?: { Tone?: string | null; SpeakingStyle?: string | null } } | undefined)?.StyleOverrideObject;
    if (rawStyle) {
        overrideTone = rawStyle.Tone ?? null;
        overrideSpeakingStyle = rawStyle.SpeakingStyle ?? null;
    } else if (chosenAgentPersona?.StyleOverride) {
        try {
            const parsed = JSON.parse(chosenAgentPersona.StyleOverride) as { Tone?: string | null; SpeakingStyle?: string | null };
            overrideTone = parsed.Tone ?? null;
            overrideSpeakingStyle = parsed.SpeakingStyle ?? null;
        } catch {
            // Ignore malformed JSON style override; fall back to persona defaults.
        }
    }
    return {
        Persona: chosenPersona,
        PersonaVendor: undefined,
        AgentPersona: chosenAgentPersona,
        Tone: overrideTone ?? chosenPersona.Tone ?? null,
        SpeakingStyle: overrideSpeakingStyle ?? chosenPersona.SpeakingStyle ?? null,
    };
}
