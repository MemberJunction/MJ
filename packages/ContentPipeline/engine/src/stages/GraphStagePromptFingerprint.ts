/**
 * @fileoverview Live extraction prompt & model-selection fingerprinting for {@link GraphStage}
 * (Findings 127, 137).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    MJAIConfigurationEntity,
    MJAIModelEntity,
    MJAIModelVendorEntity,
    MJAIPromptEntity,
    MJAIPromptModelEntity,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { StageContext } from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { ResolvePipelineRunScope } from '../PipelineProcessor.js';

function formatUpdatedAt(value: Date | string | null | undefined): string {
    return value instanceof Date ? value.toISOString() : String(value ?? '');
}

function snapshotDriverFileCapabilities(driverClasses: Iterable<string>) {
    return [...new Set([...driverClasses].map((dc) => dc.trim()).filter((dc) => dc.length > 0))].sort().map((driverClass) => {
        const snap = AIPromptRunner.InspectDriverFileCapabilities(driverClass);
        return {
            driverClass, driverResolved: snap.DriverResolved, supportsFiles: snap.SupportsFiles,
            supportedMimeTypes: [...snap.SupportedMimeTypes].map((m) => m.trim().toLowerCase()).sort(),
            maxFileSize: snap.MaxFileSize, maxFilesPerRequest: snap.MaxFilesPerRequest, hasFileAPI: snap.HasFileAPI,
        };
    });
}

function buildModelSelectionSnapshot(
    prompt: { AIModelTypeID?: string | null; SelectionStrategy?: string | null },
    referencedModelIDs: UUIDSet,
    models: readonly Pick<MJAIModelEntity, 'ID' | 'AIModelTypeID' | 'DriverClass' | 'IsActive' | 'PowerRank' | '__mj_UpdatedAt'>[],
    vendors: readonly Pick<MJAIModelVendorEntity, 'ID' | 'ModelID' | 'VendorID' | 'TypeID' | 'DriverClass' | 'Priority' | 'Status' | '__mj_UpdatedAt'>[],
) {
    const isSpecificWithBindings =
        referencedModelIDs.Size > 0 && (prompt.SelectionStrategy ?? '').trim().toLowerCase() === 'specific';
    const candidateModels = models
        .filter((m) =>
            m.IsActive !== false &&
            (isSpecificWithBindings
                ? referencedModelIDs.Has(m.ID)
                : referencedModelIDs.Has(m.ID) || !prompt.AIModelTypeID || UUIDsEqual(m.AIModelTypeID, prompt.AIModelTypeID)),
        )
        .map((m) => ({ id: m.ID.toLowerCase(), aiModelTypeID: m.AIModelTypeID?.toLowerCase() ?? null, driverClass: m.DriverClass ?? null, powerRank: m.PowerRank ?? null, updatedAt: formatUpdatedAt(m.__mj_UpdatedAt) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const candidateModelIDs = new UUIDSet([...referencedModelIDs, ...candidateModels.map((m) => m.id)]);
    const candidateModelVendors = vendors
        .filter((mv) => mv.Status === 'Active' && candidateModelIDs.Has(mv.ModelID))
        .map((mv) => ({ id: mv.ID.toLowerCase(), modelID: mv.ModelID.toLowerCase(), vendorID: mv.VendorID?.toLowerCase() ?? null, typeID: mv.TypeID?.toLowerCase() ?? null, driverClass: mv.DriverClass ?? null, priority: mv.Priority ?? null, updatedAt: formatUpdatedAt(mv.__mj_UpdatedAt) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const driverCapabilities = snapshotDriverFileCapabilities([
        ...candidateModels.map((m) => m.driverClass ?? ''),
        ...candidateModelVendors.map((mv) => mv.driverClass ?? ''),
    ]);
    return { candidateModels, candidateModelVendors, driverCapabilities };
}

function augmentFallbackWithEngineModelSelection(baseFallback: string, promptName: string, aiConfigurationID: string | null): string {
    const engine = AIEngine.Instance;
    if (!engine.Loaded) return baseFallback;
    const target = promptName.trim().toLowerCase();
    const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target);
    if (!prompt) return baseFallback;
    const promptModels = (
        engine.PromptModelsByPromptID?.get(NormalizeUUID(prompt.ID)) ??
        engine.PromptModels?.filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID)) ??
        []
    ).filter((pm) => pm.Status === 'Active' || pm.Status === 'Preview');
    const selection = buildModelSelectionSnapshot(prompt, new UUIDSet(promptModels.map((pm) => pm.ModelID)), engine.Models ?? [], engine.ModelVendors ?? []);
    const digest = createHash('sha256')
        .update(JSON.stringify({ baseFallback, aiConfigurationID: aiConfigurationID?.toLowerCase() ?? null, selectionStrategy: prompt.SelectionStrategy ?? null, aiModelTypeID: prompt.AIModelTypeID?.toLowerCase() ?? null, status: prompt.Status ?? null, promptUpdatedAt: formatUpdatedAt(prompt.__mj_UpdatedAt), ...selection }), 'utf8')
        .digest('hex');
    return `${baseFallback}|sel:${digest}`;
}

type ActiveAIModelRow = Pick<MJAIModelEntity, 'ID' | 'AIModelTypeID' | 'DriverClass' | 'IsActive' | 'PowerRank' | '__mj_UpdatedAt'>;
type ActiveAIModelVendorRow = Pick<MJAIModelVendorEntity, 'ID' | 'ModelID' | 'VendorID' | 'TypeID' | 'DriverClass' | 'Priority' | 'Status' | '__mj_UpdatedAt'>;

interface ActiveModelCatalogSnapshot {
    readonly Models: readonly ActiveAIModelRow[];
    readonly Vendors: readonly ActiveAIModelVendorRow[];
}

interface RunFingerprintCache {
    ModelsAndVendorsPromise: Promise<ActiveModelCatalogSnapshot> | null;
    readonly FingerprintByKey: Map<string, Promise<string>>;
}

/**
 * Per-run fingerprint & active model/vendor catalog cache keyed by {@link ResolvePipelineRunScope}
 * (the `PipelineProcessor` run token shared across every record in one run) and `context.Provider`
 * (Finding 137). Automatically garbage-collected when the pipeline run ends.
 */
const runFingerprintCacheByScope = new WeakMap<object, WeakMap<IMetadataProvider, RunFingerprintCache>>();

function getOrCreateRunFingerprintCache(context: StageContext): RunFingerprintCache | null {
    const scopeKey = ResolvePipelineRunScope(
        context.Signal,
        context.Configuration && typeof context.Configuration === 'object' ? context.Configuration : null,
    );
    if (!scopeKey || !context.Provider) return null;
    let byProvider = runFingerprintCacheByScope.get(scopeKey);
    if (!byProvider) {
        byProvider = new WeakMap<IMetadataProvider, RunFingerprintCache>();
        runFingerprintCacheByScope.set(scopeKey, byProvider);
    }
    let entry = byProvider.get(context.Provider);
    if (!entry) {
        entry = { ModelsAndVendorsPromise: null, FingerprintByKey: new Map<string, Promise<string>>() };
        byProvider.set(context.Provider, entry);
    }
    return entry;
}

async function loadActiveModelsAndVendorsForRun(
    rv: RunView,
    context: StageContext,
    promptLabel: string,
    runCache: RunFingerprintCache | null,
): Promise<ActiveModelCatalogSnapshot> {
    if (runCache?.ModelsAndVendorsPromise) {
        return runCache.ModelsAndVendorsPromise;
    }
    const loadPromise = (async (): Promise<ActiveModelCatalogSnapshot> => {
        const [aiModelsRes, aiModelVendorsRes] = await Promise.all([
            rv.RunView<ActiveAIModelRow>(
                { EntityName: 'MJ: AI Models', Fields: ['ID', 'AIModelTypeID', 'DriverClass', 'IsActive', 'PowerRank', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ IsActive: 1 }), ResultType: 'simple', IgnoreMaxRows: true },
                context.ContextUser,
            ),
            rv.RunView<ActiveAIModelVendorRow>(
                { EntityName: 'MJ: AI Model Vendors', Fields: ['ID', 'ModelID', 'VendorID', 'TypeID', 'DriverClass', 'Priority', 'Status', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ Status: 'Active' }), ResultType: 'simple', IgnoreMaxRows: true },
                context.ContextUser,
            ),
        ]);
        if (!aiModelsRes.Success) {
            const message = `GraphStage could not read MJ: AI Models for prompt '${promptLabel}': ${aiModelsRes.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        if (!aiModelVendorsRes.Success) {
            const message = `GraphStage could not read MJ: AI Model Vendors for prompt '${promptLabel}': ${aiModelVendorsRes.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        return { Models: aiModelsRes.Results ?? [], Vendors: aiModelVendorsRes.Results ?? [] };
    })();
    if (runCache) {
        runCache.ModelsAndVendorsPromise = loadPromise.catch((err: unknown) => {
            if (runCache.ModelsAndVendorsPromise === loadPromise) runCache.ModelsAndVendorsPromise = null;
            throw err;
        });
        return runCache.ModelsAndVendorsPromise;
    }
    return loadPromise;
}

/**
 * Resolves a live fingerprint for the extraction prompt covering ALL model-selection inputs directly
 * from `context.Provider` via `RunView` (Findings 127, 137): `MJ: AI Prompts` (`SelectionStrategy`,
 * `AIModelTypeID`, `Status`, `__mj_UpdatedAt`), active `MJ: Template Contents`, `MJ: AI Prompt Models`,
 * `MJ: AI Configurations`, active `MJ: AI Models` & `MJ: AI Model Vendors`, and active driver
 * `FileInputCapabilities` (`AIPromptRunner.InspectDriverFileCapabilities`).
 *
 * Cached once per pipeline run (keyed by `context.Signal` / `context.Configuration` + `context.Provider`)
 * so active models/vendors and resolved fingerprints are loaded once per run rather than once per item.
 */
export async function ResolveLiveExtractionPromptFingerprint(
    baseFingerprint: string,
    promptName: string,
    aiConfigurationID: string | null,
    context: StageContext,
    fallbackAugment: (base: string, name: string, cfgId: string | null) => string,
): Promise<string> {
    const trimmedName = promptName.trim();
    if (!trimmedName || !context.Provider || !('RunView' in context.Provider) || typeof context.Provider.RunView !== 'function') {
        return augmentFallbackWithEngineModelSelection(fallbackAugment(baseFingerprint, promptName, aiConfigurationID), promptName, aiConfigurationID);
    }
    const runCache = getOrCreateRunFingerprintCache(context);
    const cacheKey = `${trimmedName.toLowerCase()}::${aiConfigurationID ? aiConfigurationID.trim().toLowerCase() : ''}`;
    const existing = runCache?.FingerprintByKey.get(cacheKey);
    if (existing) {
        return existing;
    }

    const resolvePromise = resolveLiveExtractionPromptFingerprintUncached(
        baseFingerprint, trimmedName, promptName, aiConfigurationID, context, fallbackAugment, runCache,
    );
    if (runCache) {
        const guarded = resolvePromise.catch((err: unknown) => {
            if (runCache.FingerprintByKey.get(cacheKey) === guarded) runCache.FingerprintByKey.delete(cacheKey);
            throw err;
        });
        runCache.FingerprintByKey.set(cacheKey, guarded);
        return guarded;
    }
    return resolvePromise;
}

async function resolveLiveExtractionPromptFingerprintUncached(
    baseFingerprint: string,
    trimmedName: string,
    promptName: string,
    aiConfigurationID: string | null,
    context: StageContext,
    fallbackAugment: (base: string, name: string, cfgId: string | null) => string,
    runCache: RunFingerprintCache | null,
): Promise<string> {
    const rv = RunView.FromMetadataProvider(context.Provider);
    const promptRes = await rv.RunView<
        Pick<MJAIPromptEntity, 'ID' | 'Name' | 'TemplateID' | 'SelectionStrategy' | 'AIModelTypeID' | 'Status' | '__mj_UpdatedAt'>
    >({ EntityName: 'MJ: AI Prompts', Fields: ['ID', 'Name', 'TemplateID', 'SelectionStrategy', 'AIModelTypeID', 'Status', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ Name: trimmedName }), ResultType: 'simple', MaxRows: 1 }, context.ContextUser);
    if (!promptRes.Success) {
        const message = `GraphStage could not read MJ: AI Prompts '${trimmedName}' for section fingerprint: ${promptRes.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }
    const prompt = promptRes.Results?.[0];
    if (!prompt) {
        return augmentFallbackWithEngineModelSelection(fallbackAugment(baseFingerprint, promptName, aiConfigurationID), promptName, aiConfigurationID);
    }

    const [templateRes, modelRes, configRes, activeCatalog] = await Promise.all([
        prompt.TemplateID
            ? rv.RunView<Pick<MJTemplateContentEntity, 'ID' | 'TemplateText' | 'Priority' | 'IsActive' | '__mj_UpdatedAt'>>(
                  { EntityName: 'MJ: Template Contents', Fields: ['ID', 'TemplateText', 'Priority', 'IsActive', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ TemplateID: prompt.TemplateID }), ResultType: 'simple', IgnoreMaxRows: true },
                  context.ContextUser,
              )
            : Promise.resolve(null),
        rv.RunView<Pick<MJAIPromptModelEntity, 'ID' | 'PromptID' | 'ModelID' | 'VendorID' | 'ConfigurationID' | 'Priority' | 'Status' | 'EffortLevel' | '__mj_UpdatedAt'>>(
            { EntityName: 'MJ: AI Prompt Models', Fields: ['ID', 'PromptID', 'ModelID', 'VendorID', 'ConfigurationID', 'Priority', 'Status', 'EffortLevel', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ PromptID: prompt.ID }), ResultType: 'simple', IgnoreMaxRows: true },
            context.ContextUser,
        ),
        aiConfigurationID
            ? rv.RunView<Pick<MJAIConfigurationEntity, 'ID' | '__mj_UpdatedAt'>>(
                  { EntityName: 'MJ: AI Configurations', Fields: ['ID', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ ID: aiConfigurationID }), ResultType: 'simple', MaxRows: 1 },
                  context.ContextUser,
              )
            : Promise.resolve(null),
        loadActiveModelsAndVendorsForRun(rv, context, trimmedName, runCache),
    ]);

    for (const [label, res] of [
        [`MJ: Template Contents for prompt '${trimmedName}'`, templateRes],
        [`MJ: AI Prompt Models for prompt '${trimmedName}'`, modelRes],
        [`MJ: AI Configurations '${aiConfigurationID}'`, configRes],
    ] as const) {
        if (res && !res.Success) {
            const message = `GraphStage could not read ${label}: ${res.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
    }

    const templateRows = (templateRes?.Results ?? [])
        .filter((t) => t.IsActive)
        .map((t) => ({ id: t.ID.toLowerCase(), priority: t.Priority, text: t.TemplateText ?? '', updatedAt: formatUpdatedAt(t.__mj_UpdatedAt) }))
        .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const allModels = modelRes.Results ?? [];
    const tierModels = aiConfigurationID ? allModels.filter((pm) => pm.ConfigurationID == null || UUIDsEqual(pm.ConfigurationID, aiConfigurationID)) : allModels;
    const modelRows = (tierModels.length > 0 ? tierModels : allModels)
        .map((pm) => ({
            id: pm.ID.toLowerCase(), modelID: pm.ModelID.toLowerCase(), vendorID: pm.VendorID?.toLowerCase() ?? null,
            configurationID: pm.ConfigurationID?.toLowerCase() ?? null, priority: pm.Priority, status: pm.Status,
            effortLevel: pm.EffortLevel ?? null, updatedAt: formatUpdatedAt(pm.__mj_UpdatedAt),
        }))
        .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const selection = buildModelSelectionSnapshot(prompt, new UUIDSet(modelRows.map((pm) => pm.modelID)), activeCatalog.Models, activeCatalog.Vendors);
    const configRow = configRes?.Results?.[0];
    const digest = createHash('sha256')
        .update(JSON.stringify({
            promptID: prompt.ID.toLowerCase(), selectionStrategy: prompt.SelectionStrategy ?? null,
            aiModelTypeID: prompt.AIModelTypeID?.toLowerCase() ?? null, promptStatus: prompt.Status ?? null,
            promptUpdatedAt: formatUpdatedAt(prompt.__mj_UpdatedAt), templateRows,
            aiConfigurationID: aiConfigurationID?.toLowerCase() ?? null,
            configUpdatedAt: configRow ? formatUpdatedAt(configRow.__mj_UpdatedAt) : null, modelRows, ...selection,
        }), 'utf8')
        .digest('hex');
    return `prompt-live:${prompt.ID.toLowerCase()}:${digest}`;
}
