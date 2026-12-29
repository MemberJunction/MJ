/**
 * @fileoverview Provider-scoped model, inference-vendor, and credential binding helpers for
 * multi-database MJ deployments (Astra R9-H4, R10-H1/H2/H3/M1/M2, R12-H1/H2/H3/H5; Opus R10-H1/H2/H3/M1, R12-H1/H2/L14).
 *
 * Isolates secondary database providers from process-wide `AIEngine.Instance` `PromptModels`
 * and `ModelVendors` so provider B never routes managed prompts or decisions through a disabled
 * model, disabled prompt, mismatched effective driver/APIName, unpinned vendor, or nested
 * `LLMDecision` fallback while leaving primary-provider failover and `OverridePinnedVendors = true`
 * AI configurations untouched.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJAIModelVendorEntity,
    MJAIPromptModelEntity,
    MJAIVendorEntity,
    MJAIVendorTypeDefinitionEntity,
} from '@memberjunction/core-entities';
import type { MJAIModelEntityExtended, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptRunner, ModelSelectionPreviewItem } from '@memberjunction/ai-prompts';
import { IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import type { CanonAIEngineCatalog } from './CanonLearningPromptUtils';
import {
    ResolveProviderScopedEffectiveModelConfiguration,
    ResolveProviderScopedVendorPreferenceConfig,
} from './CanonProviderAgentCascade';

export {
    ResolveProviderScopedAgentInheritanceChain,
    ResolveProviderScopedAgentPersona,
    ResolveProviderScopedEffectiveAgentActions,
    ResolveProviderScopedEffectiveAgentCascade,
    ResolveProviderScopedEffectiveAgentPrompts,
    ResolveProviderScopedEffectiveModelConfiguration,
    ResolveProviderScopedStackedAdditionalInstructions,
    ResolveProviderScopedVendorPreferenceConfig,
    type ProviderScopedCascadeCatalog,
    type ProviderScopedEffectiveAgentProperties,
} from './CanonProviderAgentCascade';

/** A provider-validated `(ModelID, VendorID)` selection pair for managed prompt execution. */
export interface ProviderScopedModelSelection {
    readonly ModelID: string;
    readonly VendorID: string | null;
}

/**
 * Classifies whether a `MJ: AI Model Vendors` row represents an executable inference provider
 * (excluding `'Model Developer'` attribution rows), matching `BaseAIEngine.IsInferenceProvider`.
 */
export function IsInferenceProviderModelVendor(
    mv: MJAIModelVendorEntity,
    vendorTypeDefinitions?: ReadonlyArray<Pick<MJAIVendorTypeDefinitionEntity, 'ID' | 'Name'>>,
    strict = false,
): boolean {
    const typeName = ((mv as { readonly Type?: string | null }).Type ?? '').trim().toLowerCase();
    if (typeName === 'inference provider') {
        return true;
    }
    if (typeName.length > 0) {
        return false;
    }
    const types = vendorTypeDefinitions ?? [];
    const typeId = mv.TypeID?.trim() ?? '';
    if (typeId.length > 0) {
        const matchedType = types.find((vt) => UUIDsEqual(vt.ID, typeId));
        if (matchedType) {
            return (matchedType.Name ?? '').trim().toLowerCase() === 'inference provider';
        }
        return false;
    }
    return !strict && types.length === 0;
}

/** Computes effective execution `DriverClass` matching `BaseModelRunner.ts` (`mv.DriverClass || model.DriverClass`). */
function getEffectiveDriverClass(
    mv: Pick<MJAIModelVendorEntity, 'DriverClass'>,
    model?: Pick<MJAIModelEntityExtended, 'DriverClass'> | null,
): string {
    return (mv.DriverClass?.trim() || model?.DriverClass?.trim() || '').toLowerCase();
}

/** Computes effective execution `APIName` matching `BaseModelRunner.ts` (`mv.APIName || model.APIName`), preserving exact case for case-sensitive deployment IDs (Astra R13-H2). */
function getEffectiveAPIName(
    mv: Pick<MJAIModelVendorEntity, 'APIName'>,
    model?: Pick<MJAIModelEntityExtended, 'APIName'> | null,
): string {
    return mv.APIName?.trim() || model?.APIName?.trim() || '';
}

function canonicalizeDeploymentValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => canonicalizeDeploymentValue(item));
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>).sort()) {
            const v = (value as Record<string, unknown>)[key];
            if (v !== undefined) {
                out[key] = canonicalizeDeploymentValue(v);
            }
        }
        return out;
    }
    return value;
}

function getEffectiveDeploymentConfigSignature(
    catalog: CanonAIEngineCatalog,
    modelId: string,
    modelVendorId?: string,
): string {
    const resolved =
        typeof catalog.GetEffectiveModelConfiguration === 'function'
            ? catalog.GetEffectiveModelConfiguration(modelId, modelVendorId)
            : ResolveProviderScopedEffectiveModelConfiguration(catalog, modelId, modelVendorId);
    const sigObj = {
        OpenAICompatible: resolved?.LLM?.OpenAICompatible ?? null,
        Decision: resolved?.Decision ?? null,
    };
    return JSON.stringify(canonicalizeDeploymentValue(sigObj));
}

function buildConfigurationChainOrder(
    aiEngine: CanonAIEngineCatalog,
    configurationId?: string | null,
): Map<string, number> {
    const order = new Map<string, number>();
    const trimmed = configurationId?.trim();
    if (!trimmed) {
        return order;
    }
    const configsById = IndexByUUID(aiEngine.Configurations ?? [], (c) => c.ID);
    let curId: string | null | undefined = trimmed;
    let depth = 0;
    while (curId) {
        const norm = NormalizeUUID(curId);
        if (order.has(norm)) {
            break;
        }
        order.set(norm, depth++);
        const cfg = configsById.Get(curId);
        if (!cfg) {
            break;
        }
        curId = cfg.ParentID;
    }
    return order;
}

function isModelActiveInCatalog(
    aiEngine: CanonAIEngineCatalog,
    modelId: string,
    provider?: IMetadataProvider,
    strict = false,
): boolean {
    const models = aiEngine.Models ?? [];
    if (models.length === 0) {
        // Astra R12-H1 / Opus R12-H1: Reject missing or empty secondary model catalogs.
        if (strict) {
            return false;
        }
        return !(aiEngine.Loaded && Boolean(provider?.EntityByName?.('MJ: AI Models')));
    }
    const matched = models.find((m) => UUIDsEqual(m.ID, modelId));
    if (!matched) {
        return false;
    }
    // Astra R12-H1 / Opus R12-H1: Use the real generated entity property `IsActive` (boolean).
    return matched.IsActive === true;
}

function doesConfigOverridePinnedVendors(
    aiEngine: CanonAIEngineCatalog,
    configurationId?: string | null,
): boolean {
    if (!configurationId?.trim()) {
        return false;
    }
    // Opus R12-L14: OverridePinnedVendors is an AI Configuration Param resolved via GetVendorPreferenceConfig.
    if (typeof aiEngine.GetVendorPreferenceConfig === 'function') {
        return aiEngine.GetVendorPreferenceConfig(configurationId)?.OverridePinnedVendors === true;
    }
    return ResolveProviderScopedVendorPreferenceConfig(aiEngine, configurationId)?.OverridePinnedVendors === true;
}

function resolveAuthoritativePromptInCatalog(
    aiEngine: CanonAIEngineCatalog,
    prompt: Pick<MJAIPromptEntityExtended, 'ID'> & Partial<Pick<MJAIPromptEntityExtended, 'Status' | 'SelectionStrategy' | 'RequireSpecificModels'>>,
): Partial<MJAIPromptEntityExtended> | null {
    const prompts = aiEngine.Prompts ?? [];
    if (prompts.length > 0) {
        const hit = prompts.find((p) => UUIDsEqual(p.ID, prompt.ID));
        return hit ?? null;
    }
    return prompt;
}

function getActivePromptModelsForSelection(
    aiEngine: CanonAIEngineCatalog,
    promptId: string,
    configurationId?: string | null,
): MJAIPromptModelEntity[] {
    // Astra R13-H1: Mirror BaseModelRunner.filterPromptModelsByConfiguration & sortPromptModelsForSpecificStrategy:
    // - No configurationId: admit ONLY null-config (universal) rows.
    // - With configurationId: walk the executing provider's ParentID inheritance chain, then null-config fallback.
    const trimmedConfigId = configurationId?.trim() || '';
    const chainOrder = trimmedConfigId ? buildConfigurationChainOrder(aiEngine, trimmedConfigId) : null;
    const NULL_CONFIG_SORT_RANK = 1000; // places null-config fallback after every inherited configuration level
    const UNKNOWN_CONFIG_SORT_RANK = 999; // safety tie-break if a matched ID lacks an index

    return (aiEngine.PromptModels ?? [])
        .filter((pm) => {
            if (!UUIDsEqual(pm.PromptID, promptId) || pm.Status !== 'Active' || !pm.ModelID) {
                return false;
            }
            const pmConfigId = pm.ConfigurationID?.trim() || '';
            if (chainOrder) {
                return !pmConfigId || chainOrder.has(NormalizeUUID(pmConfigId));
            }
            return !pmConfigId;
        })
        .sort((a, b) => {
            if (chainOrder) {
                const aPos = a.ConfigurationID?.trim()
                    ? (chainOrder.get(NormalizeUUID(a.ConfigurationID)) ?? UNKNOWN_CONFIG_SORT_RANK)
                    : NULL_CONFIG_SORT_RANK;
                const bPos = b.ConfigurationID?.trim()
                    ? (chainOrder.get(NormalizeUUID(b.ConfigurationID)) ?? UNKNOWN_CONFIG_SORT_RANK)
                    : NULL_CONFIG_SORT_RANK;
                if (aPos !== bPos) {
                    return aPos - bPos;
                }
            }
            return (b.Priority ?? 0) - (a.Priority ?? 0);
        });
}

/** Returns active inference-provider `MJ: AI Model Vendors` rows for `modelId`, highest priority first. */
export function GetActiveInferenceModelVendorsForModel(
    aiEngine: CanonAIEngineCatalog,
    modelId: string,
    strict = false,
): MJAIModelVendorEntity[] {
    const vendorTypes = (aiEngine as { readonly VendorTypeDefinitions?: ReadonlyArray<MJAIVendorTypeDefinitionEntity> }).VendorTypeDefinitions;
    return (aiEngine.ModelVendors ?? [])
        .filter(
            (mv) =>
                UUIDsEqual(mv.ModelID, modelId) &&
                mv.Status === 'Active' &&
                IsInferenceProviderModelVendor(mv, vendorTypes, strict),
        )
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
}

function doesVendorIdMatchPreviewItem(
    vendorId: string,
    item: ModelSelectionPreviewItem,
    vendorsById: ReturnType<typeof IndexByUUID<MJAIVendorEntity>>,
    mvsByVendorKey: ReadonlyMap<string, ReadonlyArray<MJAIModelVendorEntity>>,
    modelForFallback?: Pick<MJAIModelEntityExtended, 'DriverClass' | 'APIName'> | null,
    isSecondary = false,
): boolean {
    const vendorEntity = vendorsById.Get(vendorId);
    const mvRows = mvsByVendorKey.get(NormalizeUUID(vendorId)) ?? [];
    const previewVendorLower = item.VendorName?.trim().toLowerCase() ?? '';
    const previewDriverLower = item.DriverClass?.trim().toLowerCase() ?? '';
    const previewApi = item.APIName?.trim() ?? '';

    const rowCompatible = (mv: MJAIModelVendorEntity): boolean => {
        const effDriver = getEffectiveDriverClass(mv, modelForFallback);
        const effApi = getEffectiveAPIName(mv, modelForFallback);
        // Astra R12-H5 / Opus R12-H2: LLMDecision nested chat prompt cannot be isolated on secondary providers.
        if (isSecondary && effDriver === 'llmdecision') {
            return false;
        }
        if (previewDriverLower) {
            if (effDriver) {
                if (effDriver !== previewDriverLower) return false;
            } else if (isSecondary) {
                return false;
            }
        }
        // Astra R13-H2: Preserve exact case on APIName and never treat a missing secondary APIName as wildcard.
        if (previewApi) {
            if (effApi) {
                if (effApi !== previewApi) return false;
            } else if (isSecondary) {
                return false;
            }
        }
        return true;
    };

    if (previewVendorLower.length > 0) {
        const rowsCompatible = (rows: ReadonlyArray<MJAIModelVendorEntity>): boolean => {
            if (rows.length === 0) {
                return !isSecondary && !previewDriverLower;
            }
            return rows.some(rowCompatible);
        };

        if (vendorEntity?.Name?.trim().toLowerCase() === previewVendorLower && rowsCompatible(mvRows)) {
            return true;
        }
        if (
            mvRows.some(
                (mv) => (mv.Vendor ?? '').trim().toLowerCase() === previewVendorLower && rowCompatible(mv),
            )
        ) {
            return true;
        }
        if (!isSecondary && !vendorEntity && mvRows.length === 0 && vendorId.trim().toLowerCase() === previewVendorLower) {
            return true;
        }
        return false;
    }

    if (previewDriverLower.length > 0) {
        return mvRows.some(rowCompatible);
    }
    return false;
}

/**
 * Intersects `PreviewModelSelection` results against the provider-scoped AI catalog by BOTH
 * `ModelID` AND active inference `VendorID`/`VendorName`/effective `DriverClass`/`APIName`
 * (Astra R9-H4 / R10-M1 / R12-H1/H2/H3/H5; Opus R10-H1 / R12-H1/H2).
 */
export function MatchPreviewSelectionToProviderCatalog(input: {
    readonly Preview: ReadonlyArray<ModelSelectionPreviewItem>;
    readonly Prompt: Pick<MJAIPromptEntityExtended, 'ID'> &
        Partial<Pick<MJAIPromptEntityExtended, 'Status' | 'SelectionStrategy' | 'RequireSpecificModels'>>;
    readonly ConfigurationID?: string | null;
    readonly AIEngineCatalog: CanonAIEngineCatalog;
    readonly AllowedModelIDs?: ReadonlyArray<string>;
    readonly RequireCredentials: boolean;
    readonly IsSecondaryProvider?: boolean;
}): ProviderScopedModelSelection[] {
    const isSecondary = input.IsSecondaryProvider === true;
    const authoritativePrompt = isSecondary
        ? resolveAuthoritativePromptInCatalog(input.AIEngineCatalog, input.Prompt)
        : input.Prompt;
    if (isSecondary) {
        if (!authoritativePrompt) {
            return [];
        }
        const effectiveStatus = authoritativePrompt.Status ?? input.Prompt.Status;
        if (effectiveStatus !== undefined && effectiveStatus !== 'Active') {
            return [];
        }
    }

    const activePromptModels = getActivePromptModelsForSelection(
        input.AIEngineCatalog,
        input.Prompt.ID,
        input.ConfigurationID,
    );

    // Astra R12-H2 / R13-H1: Enforce SelectionStrategy='Specific' + RequireSpecificModels=true on secondary
    // catalogs unconditionally (including when AllowedModelIDs is supplied).
    const effectiveStrategy = authoritativePrompt?.SelectionStrategy ?? input.Prompt.SelectionStrategy;
    const requireSpecific = authoritativePrompt?.RequireSpecificModels ?? input.Prompt.RequireSpecificModels;
    const enforceSpecificMembership = isSecondary && effectiveStrategy === 'Specific' && requireSpecific === true;
    if (enforceSpecificMembership && activePromptModels.length === 0) {
        return [];
    }

    const promptModelsByModel = new Map<string, MJAIPromptModelEntity[]>();
    for (const pm of activePromptModels) {
        const key = NormalizeUUID(pm.ModelID);
        const list = promptModelsByModel.get(key);
        if (list) list.push(pm);
        else promptModelsByModel.set(key, [pm]);
    }
    const vendorTypes = (input.AIEngineCatalog as { readonly VendorTypeDefinitions?: ReadonlyArray<MJAIVendorTypeDefinitionEntity> }).VendorTypeDefinitions;
    const configOverridesPins = doesConfigOverridePinnedVendors(input.AIEngineCatalog, input.ConfigurationID);
    const modelsById = IndexByUUID(input.AIEngineCatalog.Models ?? [], (m) => m.ID);
    const activeMVsByModel = new Map<string, MJAIModelVendorEntity[]>();
    for (const mv of input.AIEngineCatalog.ModelVendors ?? []) {
        if (mv.Status !== 'Active' || !mv.ModelID || !IsInferenceProviderModelVendor(mv, vendorTypes, isSecondary)) continue;
        const key = NormalizeUUID(mv.ModelID);
        const list = activeMVsByModel.get(key);
        if (list) list.push(mv);
        else activeMVsByModel.set(key, [mv]);
    }
    const vendorsById = IndexByUUID(input.AIEngineCatalog.Vendors ?? [], (v) => v.ID);
    const vendorsByLowerName = new Map<string, MJAIVendorEntity>();
    for (const v of input.AIEngineCatalog.Vendors ?? []) {
        const lower = (v.Name ?? '').trim().toLowerCase();
        if (lower && !vendorsByLowerName.has(lower)) {
            vendorsByLowerName.set(lower, v);
        }
    }
    const activePromptModelSet = activePromptModels.length > 0 ? new UUIDSet(activePromptModels.map((pm) => pm.ModelID)) : null;
    const allowedSet =
        input.AllowedModelIDs && input.AllowedModelIDs.length > 0
            ? enforceSpecificMembership && activePromptModelSet
                ? new UUIDSet(input.AllowedModelIDs.filter((id) => activePromptModelSet.Has(id)))
                : new UUIDSet(input.AllowedModelIDs)
            : activePromptModelSet;

    const previewSource = input.RequireCredentials
        ? input.Preview.filter((c) => c.HasCredentials === true)
        : (() => {
              const withCreds = input.Preview.filter((c) => c.HasCredentials === true);
              return withCreds.length > 0 ? withCreds : input.Preview;
          })();

    const results: ProviderScopedModelSelection[] = [];
    const seenKeys = new Set<string>();

    for (const item of previewSource) {
        const modelId = item.ModelID?.trim() ?? '';
        if (!modelId) continue;
        if (allowedSet && !allowedSet.Has(modelId)) continue;
        if (isSecondary && !isModelActiveInCatalog(input.AIEngineCatalog, modelId, undefined, true)) continue;

        const modelKey = NormalizeUUID(modelId);
        const secondaryModel = modelsById.Get(modelId);
        const rowsForModel = promptModelsByModel.get(modelKey) ?? [];
        const pinnedVendorIds = rowsForModel
            .map((pm) => pm.VendorID?.trim() ?? '')
            .filter((v) => v.length > 0);
        const hasVendorlessRow = rowsForModel.some((pm) => !pm.VendorID?.trim());
        const activeMVs = activeMVsByModel.get(modelKey) ?? [];
        const mvsByVendorKey = new Map<string, MJAIModelVendorEntity[]>();
        for (const mv of activeMVs) {
            if (!mv.VendorID) continue;
            const vKey = NormalizeUUID(mv.VendorID);
            const list = mvsByVendorKey.get(vKey);
            if (list) list.push(mv);
            else mvsByVendorKey.set(vKey, [mv]);
        }

        let resolvedVendorId: string | null = null;
        if (isSecondary) {
            if (activeMVs.length === 0) {
                continue;
            }
            if (pinnedVendorIds.length > 0 && !hasVendorlessRow && !configOverridesPins) {
                const matchedPinned = pinnedVendorIds.find(
                    (vid) =>
                        mvsByVendorKey.has(NormalizeUUID(vid)) &&
                        doesVendorIdMatchPreviewItem(vid, item, vendorsById, mvsByVendorKey, secondaryModel, true),
                );
                if (!matchedPinned) {
                    continue;
                }
                resolvedVendorId = matchedPinned;
            } else {
                const matchedMv = activeMVs.find((mv) =>
                    doesVendorIdMatchPreviewItem(mv.VendorID, item, vendorsById, mvsByVendorKey, secondaryModel, true),
                );
                if (!matchedMv) {
                    continue;
                }
                resolvedVendorId = matchedMv.VendorID;
            }
        } else if (pinnedVendorIds.length > 0 && !hasVendorlessRow) {
            const matchedPinned = pinnedVendorIds.find((vid) =>
                doesVendorIdMatchPreviewItem(vid, item, vendorsById, mvsByVendorKey, secondaryModel, false),
            );
            if (matchedPinned && (activeMVs.length === 0 || mvsByVendorKey.has(NormalizeUUID(matchedPinned)))) {
                resolvedVendorId = matchedPinned;
            } else if (activeMVs.length > 0) {
                const matchedMv = activeMVs.find((mv) =>
                    doesVendorIdMatchPreviewItem(mv.VendorID, item, vendorsById, mvsByVendorKey, secondaryModel, false),
                );
                if (!matchedMv) continue;
                resolvedVendorId = matchedMv.VendorID;
            } else {
                continue;
            }
        } else if (activeMVs.length > 0) {
            const matchedMv = activeMVs.find((mv) =>
                doesVendorIdMatchPreviewItem(mv.VendorID, item, vendorsById, mvsByVendorKey, secondaryModel, false),
            );
            if (!matchedMv) {
                continue;
            }
            resolvedVendorId = matchedMv.VendorID;
        } else if (item.VendorName?.trim()) {
            const vendorMatch = vendorsByLowerName.get(item.VendorName.trim().toLowerCase());
            resolvedVendorId = vendorMatch?.ID ?? null;
        }

        const dedupeKey = `${modelKey}::${resolvedVendorId ? NormalizeUUID(resolvedVendorId) : ''}`;
        if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            results.push({ ModelID: modelId, VendorID: resolvedVendorId });
        }
    }

    return results;
}

/**
 * Resolves the provider-scoped `(ModelID, VendorID)` override and validates that secondary-provider
 * execution through `AIPromptRunner` / `AIDecisionRunner` cannot route to an inactive model,
 * disabled prompt, mismatched effective driver/APIName, unpinned vendor, or unisolated `LLMDecision`.
 */
export function ResolveAndValidateProviderPromptOverride(input: {
    readonly Prompt: Pick<MJAIPromptEntityExtended, 'ID' | 'Name'> &
        Partial<Pick<MJAIPromptEntityExtended, 'Status' | 'SelectionStrategy' | 'RequireSpecificModels'>>;
    readonly ModelID?: string | null;
    readonly VendorID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly Provider?: IMetadataProvider;
    readonly AIEngineCatalog: CanonAIEngineCatalog;
    readonly IsSecondaryProvider: boolean;
    readonly Preview?: ReadonlyArray<ModelSelectionPreviewItem>;
}): {
    readonly ModelID: string | null;
    readonly VendorID: string | null;
    readonly AllowedVendorIDs: ReadonlyArray<string>;
} {
    const modelId = input.ModelID?.trim() || null;
    const vendorId = input.VendorID?.trim() || null;

    // Opus R10-M1: Primary provider imposes no artificial vendor restriction (preserves failover & OverridePinnedVendors).
    if (!input.IsSecondaryProvider) {
        return {
            ModelID: modelId,
            VendorID: vendorId,
            AllowedVendorIDs: [],
        };
    }

    // Astra R12-H2 / R14-M1 / R15-M6: On a secondary provider, ALWAYS require an authoritative
    // Active prompt row in the secondary catalog — never fall back to trusting an unverified
    // caller prompt when secondary prompt metadata is empty or missing.
    const secondaryPrompts = input.AIEngineCatalog.Prompts ?? [];
    const authoritativePrompt = secondaryPrompts.find((p) => UUIDsEqual(p.ID, input.Prompt.ID)) ?? null;
    if (!authoritativePrompt) {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Provider-scoped prompt isolation failed for prompt '${input.Prompt.Name}' (${input.Prompt.ID}): prompt was not found in the secondary provider catalog.`,
        );
    }
    if (authoritativePrompt.Status !== 'Active') {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Provider-scoped prompt isolation failed for prompt '${input.Prompt.Name}': prompt status is '${authoritativePrompt.Status ?? 'missing'}' (must be 'Active' on secondary provider).`,
        );
    }

    const activePromptModels = getActivePromptModelsForSelection(
        input.AIEngineCatalog,
        input.Prompt.ID,
        input.ConfigurationID,
    );
    const effectiveStrategy = authoritativePrompt.SelectionStrategy ?? input.Prompt.SelectionStrategy;
    const requireSpecific = authoritativePrompt.RequireSpecificModels ?? input.Prompt.RequireSpecificModels;
    // Astra R13-H1: Enforce SelectionStrategy='Specific' + RequireSpecificModels=true unconditionally,
    // including when an explicit ModelID override is passed.
    const enforceSpecificMembership = effectiveStrategy === 'Specific' && requireSpecific === true;
    if (enforceSpecificMembership && activePromptModels.length === 0) {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': SelectionStrategy is 'Specific' with RequireSpecificModels=true, but no active MJ: AI Prompt Models assignment exists on the secondary provider.`,
        );
    }

    const configOverridesPins = doesConfigOverridePinnedVendors(input.AIEngineCatalog, input.ConfigurationID);
    const globalVendorTypes = (AIEngine.Instance as { readonly VendorTypeDefinitions?: ReadonlyArray<MJAIVendorTypeDefinitionEntity> }).VendorTypeDefinitions;
    const allGlobalMVs = AIEngine.Instance.ModelVendors ?? [];
    const globalModelsById = IndexByUUID(AIEngine.Instance.Models ?? [], (m) => m.ID);
    const secondaryModelsById = IndexByUUID(input.AIEngineCatalog.Models ?? [], (m) => m.ID);

    const validateSingleCandidate = (
        candidateModelId: string,
        candidateVendorId: string | null,
    ): {
        readonly ModelID: string;
        readonly VendorID: string;
        readonly AllowedVendorIDs: ReadonlyArray<string>;
    } => {
        if (!isModelActiveInCatalog(input.AIEngineCatalog, candidateModelId, input.Provider, true)) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': ModelID '${candidateModelId}' is missing or inactive (IsActive !== true) on the secondary provider.`,
            );
        }
        const secondaryModel = secondaryModelsById.Get(candidateModelId);
        const globalModel = globalModelsById.Get(candidateModelId);
        const matchingRows = activePromptModels.filter((pm) => UUIDsEqual(pm.ModelID, candidateModelId));
        if (enforceSpecificMembership && matchingRows.length === 0) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': ModelID '${candidateModelId}' is not an active MJ: AI Prompt Models assignment under SelectionStrategy='Specific' with RequireSpecificModels=true.`,
            );
        }
        const pinnedVendors = matchingRows
            .map((pm) => pm.VendorID?.trim() ?? '')
            .filter((v) => v.length > 0);
        const hasVendorlessRow = matchingRows.some((pm) => !pm.VendorID?.trim());
        const providerMVs = GetActiveInferenceModelVendorsForModel(input.AIEngineCatalog, candidateModelId, true);

        if (providerMVs.length === 0) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped vendor isolation failed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): secondary provider has no active inference vendor binding.`,
            );
        }

        const providerActiveVendorSet = new UUIDSet(providerMVs.map((mv) => mv.VendorID));
        const activePinnedVendors = pinnedVendors.filter((pv) => providerActiveVendorSet.Has(pv));
        const pinsConstrained = pinnedVendors.length > 0 && !hasVendorlessRow && !configOverridesPins;
        if (pinsConstrained && activePinnedVendors.length === 0) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped vendor isolation failed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): pinned vendor(s) [${pinnedVendors.join(', ')}] have no active inference binding on the secondary provider.`,
            );
        }

        // Astra R12-H3: AllowedVendorIDs MUST reflect prompt-pin restrictions when pinsConstrained
        // is true — never widening the execution allowlist to unpinned active inference vendors.
        const allowedVendorIds: string[] = [];
        const seenAllowed = new UUIDSet();
        const addAllowed = (id: string | null | undefined): void => {
            const trimmed = id?.trim() ?? '';
            if (trimmed.length > 0 && !seenAllowed.Has(trimmed)) {
                seenAllowed.Add(trimmed);
                allowedVendorIds.push(trimmed);
            }
        };
        if (pinsConstrained) {
            for (const pv of activePinnedVendors) {
                addAllowed(pv);
            }
        } else {
            for (const mv of providerMVs) {
                addAllowed(mv.VendorID);
            }
        }

        let resolvedVendorId = candidateVendorId?.trim() || null;
        if (resolvedVendorId) {
            if (!seenAllowed.Has(resolvedVendorId)) {
                throw new CanonGovernanceError(
                    'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                    `Provider-scoped vendor isolation failed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): requested VendorID '${resolvedVendorId}' is not among allowed active inference vendors [${allowedVendorIds.join(', ')}].`,
                );
            }
        } else if (activePinnedVendors.length > 0) {
            resolvedVendorId = activePinnedVendors[0];
        } else if (allowedVendorIds.length === 1) {
            resolvedVendorId = allowedVendorIds[0];
        } else {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped vendor isolation failed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): ambiguous vendorless binding across ${allowedVendorIds.length} active inference vendors [${allowedVendorIds.join(', ')}]; pin a VendorID on MJ: AI Prompt Models or supply an explicit VendorID.`,
            );
        }

        const allowedSet = new UUIDSet(allowedVendorIds);
        const allowedProviderMVs = providerMVs.filter((mv) => allowedSet.Has(mv.VendorID));

        // Astra R12-H5 / Opus R12-H2: Reject LLMDecision on secondary providers (nested chat prompt).
        const hasLLMDecisionLocal = allowedProviderMVs.some(
            (mv) => getEffectiveDriverClass(mv, secondaryModel) === 'llmdecision',
        );
        if (hasLLMDecisionLocal) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): LLMDecision driver cannot guarantee secondary-provider isolation for its nested chat prompt.`,
            );
        }

        const globalInferenceMVs = allGlobalMVs.filter(
            (mv) =>
                UUIDsEqual(mv.ModelID, candidateModelId) &&
                mv.Status === 'Active' &&
                IsInferenceProviderModelVendor(mv, globalVendorTypes, true),
        );
        const matchingGlobalMVs = globalInferenceMVs.filter((mv) => allowedSet.Has(mv.VendorID));
        const hasGlobalChosenVendor = matchingGlobalMVs.some((mv) => UUIDsEqual(mv.VendorID, resolvedVendorId!));
        if (matchingGlobalMVs.length === 0 || !hasGlobalChosenVendor) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped vendor binding cannot be guaranteed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): global AIEngine lacks an active inference binding for required VendorID '${resolvedVendorId}'.`,
            );
        }
        const unapprovedGlobalVendor = globalInferenceMVs.find((mv) => !allowedSet.Has(mv.VendorID));
        if (unapprovedGlobalVendor) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped vendor isolation cannot be guaranteed for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}'): global AIEngine exposes unapproved active inference VendorID '${unapprovedGlobalVendor.VendorID}' outside allowed provider vendors [${allowedVendorIds.join(', ')}].`,
            );
        }

        // Astra R12-H3 / R13-H2: Compare EFFECTIVE DriverClass, exact-case APIName, and effective
        // deployment configuration (OpenAICompatible BaseURL/APIKeyEnvSuffix/headers + Decision limits).
        const providerBindingsByVendor = new Map<string, Array<{ driver: string; apiName: string; configSig: string }>>();
        for (const mv of allowedProviderMVs) {
            const vKey = NormalizeUUID(mv.VendorID);
            const effDriver = getEffectiveDriverClass(mv, secondaryModel);
            const effApi = getEffectiveAPIName(mv, secondaryModel);
            const configSig = getEffectiveDeploymentConfigSignature(input.AIEngineCatalog, candidateModelId, mv.ID);
            let list = providerBindingsByVendor.get(vKey);
            if (!list) {
                list = [];
                providerBindingsByVendor.set(vKey, list);
            }
            list.push({ driver: effDriver, apiName: effApi, configSig });
        }
        const mismatchedGlobalBinding = matchingGlobalMVs.find((gmv) => {
            const localBindings = providerBindingsByVendor.get(NormalizeUUID(gmv.VendorID)) ?? [];
            const globalDriver = getEffectiveDriverClass(gmv, globalModel);
            const globalApi = getEffectiveAPIName(gmv, globalModel);
            const globalConfigSig = getEffectiveDeploymentConfigSignature(AIEngine.Instance, candidateModelId, gmv.ID);
            if (globalDriver === 'llmdecision') {
                return true;
            }
            if (localBindings.length === 0) {
                return true;
            }
            return !localBindings.some((lb) => {
                const driverOk =
                    lb.driver.length > 0
                        ? globalDriver === lb.driver
                        : globalDriver.length === 0;
                // Astra R13-H2: Exact case-sensitive APIName parity; missing secondary APIName is NOT a wildcard.
                const apiOk =
                    lb.apiName.length > 0
                        ? globalApi === lb.apiName
                        : globalApi.length === 0;
                const configOk = globalConfigSig === lb.configSig;
                return driverOk && apiOk && configOk;
            });
        });
        if (mismatchedGlobalBinding) {
            const effGlobalDrv = getEffectiveDriverClass(mismatchedGlobalBinding, globalModel) || 'missing';
            const effGlobalApi = getEffectiveAPIName(mismatchedGlobalBinding, globalModel) || 'missing';
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped effective DriverClass/APIName/configuration mismatch for prompt '${input.Prompt.Name}' (ModelID '${candidateModelId}', VendorID '${mismatchedGlobalBinding.VendorID}'): global AIEngine binding ('${effGlobalDrv}'/'${effGlobalApi}') does not match secondary provider catalog.`,
            );
        }

        return {
            ModelID: candidateModelId,
            VendorID: resolvedVendorId,
            AllowedVendorIDs: allowedVendorIds,
        };
    };

    if (modelId) {
        return validateSingleCandidate(modelId, vendorId);
    }

    const candidates: Array<{ ModelID: string; VendorID: string | null }> = [];
    if (input.Preview && input.Preview.length > 0) {
        const matchedPreview = MatchPreviewSelectionToProviderCatalog({
            Preview: input.Preview,
            Prompt: authoritativePrompt as Pick<MJAIPromptEntityExtended, 'ID'> &
                Partial<Pick<MJAIPromptEntityExtended, 'Status' | 'SelectionStrategy' | 'RequireSpecificModels'>>,
            ConfigurationID: input.ConfigurationID,
            AIEngineCatalog: input.AIEngineCatalog,
            RequireCredentials: true,
            IsSecondaryProvider: true,
        });
        if (matchedPreview.length === 0) {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': no credentialed preview candidate matches secondary provider catalog bindings.`,
            );
        }
        for (const item of matchedPreview) {
            candidates.push({ ModelID: item.ModelID, VendorID: vendorId ?? item.VendorID });
        }
    } else if (activePromptModels.length > 0) {
        for (const pm of activePromptModels) {
            candidates.push({ ModelID: pm.ModelID, VendorID: vendorId ?? (pm.VendorID?.trim() || null) });
        }
    } else {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': no active MJ: AI Prompt Models binding exists on the secondary provider.`,
        );
    }

    let lastErr: unknown = null;
    for (const candidate of candidates) {
        try {
            return validateSingleCandidate(candidate.ModelID, candidate.VendorID);
        } catch (err: unknown) {
            lastErr = err;
        }
    }
    if (lastErr instanceof CanonGovernanceError) {
        throw lastErr;
    }
    throw new CanonGovernanceError(
        'PROVIDER_MODEL_BINDING_UNSUPPORTED',
        `Provider-scoped model isolation failed for prompt '${input.Prompt.Name}': no candidate model/vendor passed secondary-provider validation.`,
    );
}

/** Non-throwing readiness probe for secondary-provider model/vendor compatibility (Opus R10-H1). */
export function IsProviderPromptOverrideCompatible(
    input: Parameters<typeof ResolveAndValidateProviderPromptOverride>[0],
): boolean {
    if (!input.IsSecondaryProvider) {
        return true;
    }
    try {
        ResolveAndValidateProviderPromptOverride(input);
        return true;
    } catch {
        return false;
    }
}

/**
 * Collects priority-ordered `(ModelID, VendorID)` candidates for `prompt` using credentialed
 * `PreviewModelSelection` intersected against the provider-scoped AI catalog when available,
 * falling back to active `PromptModels` only when the catalog has no `ModelTypes` preview.
 */
export function CollectOrderedPromptModelSelections(
    prompt: MJAIPromptEntityExtended,
    runner: AIPromptRunner,
    configurationId?: string | null,
    requireCredentialsWhenPreviewAvailable = false,
    aiEngine: CanonAIEngineCatalog = AIEngine.Instance,
    isSecondaryProvider = false,
): ProviderScopedModelSelection[] {
    const activePromptModels = getActivePromptModelsForSelection(aiEngine, prompt.ID, configurationId);
    const hasCatalog = Array.isArray(aiEngine.ModelTypes) && aiEngine.ModelTypes.length > 0;
    if (hasCatalog) {
        if (typeof runner.PreviewModelSelection !== 'function') {
            if (requireCredentialsWhenPreviewAvailable) return [];
        } else {
            try {
                const preview = runner.PreviewModelSelection(prompt, configurationId ?? undefined);
                if (Array.isArray(preview) && preview.length > 0) {
                    const matched = MatchPreviewSelectionToProviderCatalog({
                        Preview: preview,
                        Prompt: prompt,
                        ConfigurationID: configurationId,
                        AIEngineCatalog: aiEngine,
                        RequireCredentials: requireCredentialsWhenPreviewAvailable,
                        IsSecondaryProvider: isSecondaryProvider,
                    });
                    if (requireCredentialsWhenPreviewAvailable || matched.length > 0) {
                        return matched;
                    }
                }
                if (requireCredentialsWhenPreviewAvailable) return [];
            } catch {
                if (requireCredentialsWhenPreviewAvailable) return [];
            }
        }
    }
    const out: ProviderScopedModelSelection[] = [];
    const seen = new UUIDSet();
    for (const pm of activePromptModels) {
        const trimmed = pm.ModelID?.trim() ?? '';
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            out.push({ ModelID: trimmed, VendorID: pm.VendorID?.trim() || null });
        }
    }
    return out;
}

/** Collects deduplicated ordered model IDs from {@link CollectOrderedPromptModelSelections}. */
export function CollectOrderedPromptModelIDs(
    prompt: MJAIPromptEntityExtended,
    runner: AIPromptRunner,
    configurationId?: string | null,
    requireCredentialsWhenPreviewAvailable = false,
    aiEngine: CanonAIEngineCatalog = AIEngine.Instance,
    isSecondaryProvider = false,
): string[] {
    const out: string[] = [];
    const seen = new UUIDSet();
    for (const sel of CollectOrderedPromptModelSelections(
        prompt,
        runner,
        configurationId,
        requireCredentialsWhenPreviewAvailable,
        aiEngine,
        isSecondaryProvider,
    )) {
        if (!seen.Has(sel.ModelID)) {
            seen.Add(sel.ModelID);
            out.push(sel.ModelID);
        }
    }
    return out;
}
