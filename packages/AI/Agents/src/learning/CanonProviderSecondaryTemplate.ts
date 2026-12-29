/**
 * @fileoverview Execution-scoped secondary-provider catalog refresh coordinator (Astra R11-H2 /
 * R12-M1) and provider-scoped template validation/rendering helper (Astra R11-M1 / R12-H6/H7;
 * Opus R12-H3/M3/L13/L15).
 *
 * Ensures that:
 * 1. Secondary-provider metadata snapshots and in-flight refreshes live inside each top-level
 *    `AsyncLocalStorage` execution scope so overlapping executions never join stale pre-revocation
 *    refreshes while concurrent lookups within one execution share a single `BypassCache` read.
 * 2. Secondary-provider prompt templates (including hierarchical `childPrompts`) validate strictly
 *    against active `MJ: Templates` and active `MJ: Template Contents` rows on the executing
 *    provider before dispatch; real `AIPromptRunner` instances render parent, children, system
 *    placeholders, native-tool flags, and failover rerenders natively from `params.provider`.
 *
 * @module @memberjunction/ai-agents
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    ResolveArtifactTypeByMime,
    type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import {
    AIPromptParams,
    ResolvePromptRunUserID,
    type AIPromptRunResult,
    type ChildPromptParam,
    type ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AIPromptRunner,
    ApplySecondaryTemplateParamDefaults,
    BuildSecondaryTemplatePolicyEntity,
    EnsureSecondaryTemplateNunjucksReady,
    IsSecondaryProviderRelativeToEngine,
    LoadAndExpandSecondaryProviderTemplate,
    LoadRawSecondaryProviderTemplateText,
    type AIDecisionParams,
    type AIDecisionRunResult,
    type ModelSelectionPreviewItem,
} from '@memberjunction/ai-prompts';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import { AgentPromptExecutionScope } from '../helpers/AgentPIIScope.js';

/** Per-execution isolated state for secondary-provider catalog snapshots and in-flight loads (Astra R12-M1). */
interface ProviderCatalogExecutionScopeState {
    readonly RefreshedAIKeys: WeakMap<IMetadataProvider, Set<string>>;
    readonly RefreshedActionKeys: WeakMap<IMetadataProvider, Set<string>>;
    readonly AISnapshots: WeakMap<IMetadataProvider, Map<string, unknown>>;
    readonly ActionSnapshots: WeakMap<IMetadataProvider, Map<string, unknown>>;
    readonly AIInFlight: WeakMap<IMetadataProvider, Map<string, Promise<unknown>>>;
    readonly ActionInFlight: WeakMap<IMetadataProvider, Map<string, Promise<unknown>>>;
}

const providerCatalogScopeStorage = new AsyncLocalStorage<ProviderCatalogExecutionScopeState>();

/**
 * Runs `fn` inside a top-level execution scope so secondary-provider AI/Action metadata catalogs
 * refresh once at entry for each `(provider, principal)` and stay isolated from overlapping
 * executions (Astra R11-H2 / R12-M1).
 */
export function RunInProviderCatalogExecutionScope<T>(fn: () => Promise<T>): Promise<T> {
    if (providerCatalogScopeStorage.getStore()) {
        return fn();
    }
    return providerCatalogScopeStorage.run(
        {
            RefreshedAIKeys: new WeakMap(),
            RefreshedActionKeys: new WeakMap(),
            AISnapshots: new WeakMap(),
            ActionSnapshots: new WeakMap(),
            AIInFlight: new WeakMap(),
            ActionInFlight: new WeakMap(),
        },
        fn,
    );
}

/** Returns `true` when code is running inside an active `RunInProviderCatalogExecutionScope`. */
export function IsInProviderCatalogExecutionScope(): boolean {
    return providerCatalogScopeStorage.getStore() !== undefined;
}

/**
 * Returns `true` if the current top-level execution scope already refreshed the requested catalog
 * for `(provider, contextUser)`. Outside any execution scope, always returns `false` so callers
 * refresh against the provider and observe administrative revocations immediately.
 */
export function WasCatalogRefreshedInCurrentExecution(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): boolean {
    const store = providerCatalogScopeStorage.getStore();
    if (!store) {
        return false;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) {
        return false;
    }
    const map = kind === 'ai' ? store.RefreshedAIKeys : store.RefreshedActionKeys;
    return map.get(provider)?.has(userKey) === true;
}

/** Marks `(provider, contextUser)` as refreshed within the active execution scope (no-op outside a scope). */
export function MarkCatalogRefreshedInCurrentExecution(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): void {
    const store = providerCatalogScopeStorage.getStore();
    if (!store) {
        return;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) {
        return;
    }
    const map = kind === 'ai' ? store.RefreshedAIKeys : store.RefreshedActionKeys;
    let set = map.get(provider);
    if (!set) {
        set = new Set<string>();
        map.set(provider, set);
    }
    set.add(userKey);
}

/** Reads the execution-scoped catalog snapshot for `(kind, provider, contextUser)` if inside a scope. */
export function GetExecutionScopedCatalogSnapshot<T>(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): T | undefined {
    const store = providerCatalogScopeStorage.getStore();
    if (!store) {
        return undefined;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) {
        return undefined;
    }
    const map = kind === 'ai' ? store.AISnapshots : store.ActionSnapshots;
    return map.get(provider)?.get(userKey) as T | undefined;
}

/** Stores the execution-scoped catalog snapshot for `(kind, provider, contextUser)` if inside a scope. */
export function SetExecutionScopedCatalogSnapshot<T>(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    value: T,
): void {
    const store = providerCatalogScopeStorage.getStore();
    if (!store) {
        return;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) {
        return;
    }
    const map = kind === 'ai' ? store.AISnapshots : store.ActionSnapshots;
    let byUser = map.get(provider);
    if (!byUser) {
        byUser = new Map<string, unknown>();
        map.set(provider, byUser);
    }
    byUser.set(userKey, value);
}

/** Deletes the execution-scoped catalog snapshot for `(kind, provider, contextUser)` if inside a scope. */
export function DeleteExecutionScopedCatalogSnapshot(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): void {
    const store = providerCatalogScopeStorage.getStore();
    if (!store) {
        return;
    }
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!userKey) {
        return;
    }
    const map = kind === 'ai' ? store.AISnapshots : store.ActionSnapshots;
    map.get(provider)?.delete(userKey);
}

/**
 * Coordinates concurrent in-flight refreshes strictly within the SAME execution scope so parallel
 * lookups inside one run share one read while overlapping executions NEVER join an earlier
 * pre-revocation read (Astra R11-H2 / R12-M1).
 */
export function RunCoordinatedCatalogLoad<T>(
    kind: 'ai' | 'action',
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    loader: () => Promise<T>,
): Promise<T> {
    const store = providerCatalogScopeStorage.getStore();
    const userKey = UserScopedCacheKey(contextUser?.ID);
    if (!store || !userKey) {
        // Standalone calls outside an execution scope always execute a fresh authoritative read.
        return loader();
    }
    const inFlightMap = kind === 'ai' ? store.AIInFlight : store.ActionInFlight;
    let byUser = inFlightMap.get(provider);
    if (!byUser) {
        byUser = new Map<string, Promise<unknown>>();
        inFlightMap.set(provider, byUser);
    }
    const existing = byUser.get(userKey);
    if (existing) {
        return existing as Promise<T>;
    }
    const promise = loader().finally(() => {
        if (byUser?.get(userKey) === promise) {
            byUser.delete(userKey);
        }
    });
    byUser.set(userKey, promise);
    return promise;
}

/**
 * Loads raw active template text strictly from a secondary `provider` (for template inspection such
 * as specialization relocation and volatile-marker detection, Astra R12-H6/H7).
 */
export async function LoadSecondaryProviderTemplateText(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    templateId: string,
): Promise<string | null> {
    const trimmed = templateId?.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const loaded = await LoadRawSecondaryProviderTemplateText(provider, contextUser, { ID: trimmed });
        return loaded?.Text ?? null;
    } catch {
        return null;
    }
}

/**
 * Pre-validates that the root prompt and all nested `childPrompts` are active in the secondary
 * provider catalog with matching authoritative `TemplateID` (Astra R13-H1 / R14-M1) and resolve
 * active templates and active literal includes strictly on `provider` (failing closed with
 * `CanonGovernanceError` before any model dispatch, Astra R12-H6/H7; Opus R12-H3).
 */
export async function ValidateSecondaryProviderPromptTemplateGraph(input: {
    readonly Prompt: { readonly ID: string; readonly Name: string; readonly Status?: string | null; readonly TemplateID?: string | null };
    readonly ChildPrompts?: ReadonlyArray<ChildPromptParam>;
    readonly Provider: IMetadataProvider;
    readonly ContextUser?: UserInfo;
    readonly SecondaryPrompts?: ReadonlyArray<{
        readonly ID: string;
        readonly Name?: string | null;
        readonly Status?: string | null;
        readonly TemplateID?: string | null;
    }>;
    readonly RequireCatalogLookup?: boolean;
}): Promise<void> {
    const catalogPrompts = input.SecondaryPrompts ?? [];
    // Astra R15-M6: Require authoritative secondary-catalog verification unconditionally unless
    // explicitly disabled (never silently trust caller prompts when secondary catalog is empty).
    const enforceCatalogAuthority = input.RequireCatalogLookup !== false;
    const validateOne = async (
        p: { readonly ID: string; readonly Name: string; readonly Status?: string | null; readonly TemplateID?: string | null },
        children?: ReadonlyArray<ChildPromptParam>,
        isChild = false,
    ): Promise<void> => {
        const roleLabel = isChild ? 'child prompt' : 'root prompt';
        let effectiveTemplateId = p.TemplateID?.trim() ?? '';
        if (enforceCatalogAuthority) {
            const authoritative = catalogPrompts.find((sp) => UUIDsEqual(sp.ID, p.ID)) ?? null;
            if (!authoritative) {
                throw new CanonGovernanceError(
                    'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                    `Secondary-provider ${roleLabel} '${p.Name}' (${p.ID}) was not found in the secondary provider catalog.`,
                );
            }
            if (authoritative.Status !== 'Active') {
                throw new CanonGovernanceError(
                    'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                    `Secondary-provider ${roleLabel} '${p.Name}' is not active (Status: '${authoritative.Status ?? 'missing'}').`,
                );
            }
            const authTemplateId = authoritative.TemplateID?.trim() ?? '';
            const callerTemplateId = p.TemplateID?.trim() ?? '';
            // Astra R14-M1: Reject stale caller-supplied TemplateID that conflicts with the
            // authoritative secondary prompt record; always validate authoritative TemplateID.
            const hasTemplateDrift =
                (callerTemplateId.length > 0 && authTemplateId.length === 0) ||
                (callerTemplateId.length === 0 && authTemplateId.length > 0) ||
                (callerTemplateId.length > 0 && authTemplateId.length > 0 && !UUIDsEqual(callerTemplateId, authTemplateId));
            if (hasTemplateDrift) {
                throw new CanonGovernanceError(
                    'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                    `Secondary-provider ${roleLabel} '${p.Name}' (${p.ID}) TemplateID '${callerTemplateId || 'none'}' does not match authoritative secondary catalog TemplateID '${authTemplateId || 'none'}'.`,
                );
            }
            effectiveTemplateId = authTemplateId;
        } else if (p.Status !== undefined && p.Status !== 'Active') {
            throw new CanonGovernanceError(
                'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                `Secondary-provider ${roleLabel} '${p.Name}' is not active (Status: '${p.Status ?? 'missing'}').`,
            );
        }
        if (effectiveTemplateId) {
            try {
                await LoadAndExpandSecondaryProviderTemplate(input.Provider, input.ContextUser, effectiveTemplateId, p.Name);
            } catch (err: unknown) {
                throw new CanonGovernanceError(
                    'PROVIDER_MODEL_BINDING_UNSUPPORTED',
                    err instanceof Error ? err.message : String(err),
                );
            }
        }
        if (children && children.length > 0) {
            for (const child of children) {
                if (child?.childPrompt?.prompt) {
                    await validateOne(child.childPrompt.prompt, child.childPrompt.childPrompts, true);
                }
            }
        }
    };
    await validateOne(input.Prompt, input.ChildPrompts, false);
}

/**
 * Resolves and renders a prompt's `TemplateID` strictly against a secondary `provider` (Astra
 * R11-M1 / R12-H7 / R14-M2; Opus R12-H3 / R14-L4). Preserves `AIPromptRunner.RenderOptions`
 * autoescape semantics (default autoescape unless `Autoescape === false`), applies scoped
 * `MJ: Template Params` defaults, initializes Nunjucks custom filters without hitting the primary
 * DB, and rejects inactive or unusable templates.
 */
export async function RenderSecondaryProviderPromptTemplate(input: {
    readonly Prompt: { readonly ID: string; readonly Name: string; readonly TemplateID?: string | null };
    readonly Provider: IMetadataProvider;
    readonly ContextUser?: UserInfo;
    readonly Data?: Record<string, unknown>;
    readonly TemplateData?: Record<string, unknown>;
    readonly Autoescape?: boolean;
    readonly ExistingSystemPromptOverride?: string | null;
    readonly CanRenderTemplate?: (template: MJTemplateEntityExtended, content: MJTemplateContentEntity) => boolean;
}): Promise<string | undefined> {
    if (input.ExistingSystemPromptOverride != null) {
        return input.ExistingSystemPromptOverride;
    }
    const templateId = input.Prompt.TemplateID?.trim();
    if (!templateId) {
        return undefined;
    }
    let loaded: Awaited<ReturnType<typeof LoadAndExpandSecondaryProviderTemplate>>;
    try {
        loaded = await LoadAndExpandSecondaryProviderTemplate(
            input.Provider,
            input.ContextUser,
            templateId,
            input.Prompt.Name,
        );
    } catch (err: unknown) {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            err instanceof Error ? err.message : String(err),
        );
    }
    if (
        input.CanRenderTemplate &&
        !input.CanRenderTemplate(
            BuildSecondaryTemplatePolicyEntity(loaded),
            loaded.ContentRecord as unknown as MJTemplateContentEntity,
        )
    ) {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Secondary-provider template rendering for prompt '${input.Prompt.Name}' was blocked by the runner's CanRenderTemplate policy.`,
        );
    }
    const mergedData: Record<string, unknown> = ApplySecondaryTemplateParamDefaults(
        loaded.Params,
        loaded.ContentRecord.ID,
        {
            ...(input.Data ?? {}),
            ...(input.TemplateData ?? {}),
        },
    );
    EnsureSecondaryTemplateNunjucksReady(TemplateEngineServer.Instance);
    const renderOptions =
        input.Autoescape === false
            ? { autoescape: false, ContextUser: input.ContextUser }
            : { ContextUser: input.ContextUser };
    const renderRes = await TemplateEngineServer.Instance.RenderTemplateSimple(loaded.ExpandedText, mergedData, renderOptions);
    if (!renderRes.Success || typeof renderRes.Output !== 'string') {
        throw new CanonGovernanceError(
            'PROVIDER_MODEL_BINDING_UNSUPPORTED',
            `Secondary-provider template rendering for prompt '${input.Prompt.Name}' failed: ${renderRes.Message ?? 'unknown render error'}.`,
        );
    }
    return renderRes.Output;
}

/**
 * Verifies post-execution `(ModelID, VendorID)` against secondary-provider isolation bounds
 * (Opus R11-H3 / R12-L13). On failed runs where no model/vendor executed, returns `null` so the
 * real upstream failure reason is preserved instead of being masked by `'missing'/'missing'`.
 */
export function VerifySecondaryPromptExecutionOutcome(
    promptName: string,
    isolation: {
        readonly IsSecondaryProvider: boolean;
        readonly ModelID: string | null;
        readonly AllowedVendorIDs: ReadonlyArray<string>;
    },
    result: Pick<AIPromptRunResult, 'success' | 'promptRun' | 'modelInfo'>,
): string | null {
    if (!isolation.IsSecondaryProvider) {
        return null;
    }
    const actualModelId = result.promptRun?.ModelID?.trim() || result.modelInfo?.modelId?.trim() || null;
    const actualVendorId = result.promptRun?.VendorID?.trim() || result.modelInfo?.vendorId?.trim() || null;
    // Opus R12-L13 / Astra R13-L1: On failed runs, preserve the original error when execution metadata
    // is absent/partial; only report a binding violation if a recorded ModelID/VendorID actively diverged.
    if (!result.success) {
        const explicitModelMismatch = Boolean(
            isolation.ModelID && actualModelId && !UUIDsEqual(actualModelId, isolation.ModelID),
        );
        const explicitVendorMismatch = Boolean(
            isolation.AllowedVendorIDs.length > 0 &&
                actualVendorId &&
                !isolation.AllowedVendorIDs.some((vid) => UUIDsEqual(vid, actualVendorId)),
        );
        if (explicitModelMismatch || explicitVendorMismatch) {
            return `Secondary-provider prompt '${promptName}' executed on unapproved model/vendor ('${actualModelId ?? 'missing'}'/'${actualVendorId ?? 'missing'}') outside secondary provider catalog.`;
        }
        return null;
    }
    const modelMismatch = Boolean(isolation.ModelID && (!actualModelId || !UUIDsEqual(actualModelId, isolation.ModelID)));
    const vendorMismatch = Boolean(
        isolation.AllowedVendorIDs.length > 0 &&
            (!actualVendorId || !isolation.AllowedVendorIDs.some((vid) => UUIDsEqual(vid, actualVendorId))),
    );
    if (modelMismatch || vendorMismatch) {
        return `Secondary-provider prompt '${promptName}' executed on unapproved model/vendor ('${actualModelId ?? 'missing'}'/'${actualVendorId ?? 'missing'}') outside secondary provider catalog.`;
    }
    return null;
}

/**
 * Executes an `AIPromptParams` call through `runner.ExecutePrompt` with full secondary-provider
 * model/vendor pinning, secondary-provider hierarchical template isolation, and post-exec vendor
 * verification (Astra R12-H6/H7/M2; Opus R12-H3/M3/L13).
 */
export async function ExecutePromptWithSecondaryIsolation<T = unknown>(input: {
    readonly Runner: Pick<AIPromptRunner, 'ExecutePrompt'> & Partial<Pick<AIPromptRunner, 'PreviewModelSelection'>>;
    readonly Params: AIPromptParams;
    readonly ResolveIsolation: (args: {
        readonly Prompt: AIPromptParams['prompt'];
        readonly Provider?: IMetadataProvider;
        readonly ContextUser?: UserInfo;
        readonly ModelID?: string | null;
        readonly VendorID?: string | null;
        readonly ConfigurationID?: string | null;
        readonly Preview?: ReadonlyArray<ModelSelectionPreviewItem>;
    }) => Promise<{
        readonly IsSecondaryProvider: boolean;
        readonly ModelID: string | null;
        readonly VendorID: string | null;
        readonly AllowedVendorIDs: ReadonlyArray<string>;
        readonly SecondaryPrompts?: ReadonlyArray<{
            readonly ID: string;
            readonly Name?: string | null;
            readonly Status?: string | null;
            readonly TemplateID?: string | null;
        }>;
        readonly RequireCatalogLookup?: boolean;
    }>;
}): Promise<AIPromptRunResult<T>> {
    const params = input.Params;
    const provider = params.provider;
    // Astra R12-H6 / Opus R12-H3: Isolate against the effective modelSelectionPrompt when specified.
    const selectionPrompt = params.modelSelectionPrompt ?? params.prompt;
    let preview: ModelSelectionPreviewItem[] | undefined;
    if (provider && typeof input.Runner.PreviewModelSelection === 'function') {
        try {
            const raw = input.Runner.PreviewModelSelection(selectionPrompt, params.configurationId, params);
            if (Array.isArray(raw) && raw.length > 0) {
                preview = raw;
            }
        } catch {
            preview = undefined;
        }
    }
    const isolation = await input.ResolveIsolation({
        Prompt: selectionPrompt,
        Provider: provider,
        ContextUser: params.contextUser,
        ModelID: params.override?.modelId ?? null,
        VendorID: params.override?.vendorId ?? null,
        ConfigurationID: params.configurationId ?? null,
        Preview: preview,
    });
    if (!isolation.IsSecondaryProvider) {
        return input.Runner.ExecutePrompt<T>(params);
    }

    const effectiveParams: AIPromptParams = Object.assign(
        Object.create(Object.getPrototypeOf(params) as object),
        params,
    ) as AIPromptParams;
    if (isolation.ModelID || isolation.VendorID) {
        effectiveParams.override = {
            ...(params.override ?? {}),
            ...(isolation.ModelID ? { modelId: isolation.ModelID } : {}),
            ...(isolation.VendorID ? { vendorId: isolation.VendorID } : {}),
        };
    }

    const hasChildPrompts = Boolean(params.childPrompts && params.childPrompts.length > 0);
    const isRealNativePromptRunner =
        input.Runner instanceof AIPromptRunner && input.Runner.ExecutePrompt === AIPromptRunner.prototype.ExecutePrompt;

    if (provider && params.systemPromptOverride == null) {
        // Always pre-validate root + all child prompt statuses & templates strictly on provider B before dispatch.
        await ValidateSecondaryProviderPromptTemplateGraph({
            Prompt: params.prompt,
            ChildPrompts: params.childPrompts,
            Provider: provider,
            ContextUser: params.contextUser,
            SecondaryPrompts: isolation.SecondaryPrompts,
            RequireCatalogLookup: isolation.RequireCatalogLookup,
        });
        // Real AIPromptRunner now natively renders root, childPrompts, system placeholders,
        // autoescape, and native-tool rerenders from params.provider — do NOT bypass it with
        // systemPromptOverride (Astra R12-H6 / Opus R12-H3). Only pre-render systemPromptOverride
        // for mocked/stubbed single-template runners that do not invoke executePromptCore.
        if (!hasChildPrompts && !isRealNativePromptRunner && params.prompt?.TemplateID) {
            const runnerPolicy = input.Runner as unknown as {
                CanRenderTemplate?: (template: MJTemplateEntityExtended, content: MJTemplateContentEntity) => boolean;
            };
            const rendered = await RenderSecondaryProviderPromptTemplate({
                Prompt: params.prompt,
                Provider: provider,
                ContextUser: params.contextUser,
                Data: params.data as Record<string, unknown> | undefined,
                TemplateData: params.templateData as Record<string, unknown> | undefined,
                Autoescape: params.templateAutoescape,
                ExistingSystemPromptOverride: params.systemPromptOverride,
                CanRenderTemplate:
                    typeof runnerPolicy.CanRenderTemplate === 'function'
                        ? (t, c) => runnerPolicy.CanRenderTemplate!(t, c)
                        : undefined,
            });
            if (rendered !== undefined) {
                effectiveParams.systemPromptOverride = rendered;
            }
        }
    }

    const result = await input.Runner.ExecutePrompt<T>(effectiveParams);
    const mismatchMsg = VerifySecondaryPromptExecutionOutcome(selectionPrompt?.Name ?? 'unknown', isolation, result);
    if (mismatchMsg) {
        return {
            ...result,
            success: false,
            errorMessage: mismatchMsg,
        };
    }
    return result;
}

/**
 * Executes an `AIDecisionParams` call with secondary-provider model/vendor isolation and
 * post-execution verification (Opus R11-H3 / R12-M3/L13/L15; Astra R12-H5/M2).
 */
export async function ExecuteDecisionWithSecondaryIsolation(input: {
    readonly Runner: {
        ExecuteDecision(params: AIDecisionParams): Promise<AIDecisionRunResult>;
        PreviewModelSelection?: (
            prompt: AIDecisionParams['prompt'],
            configId?: string,
            params?: AIPromptParams,
        ) => ModelSelectionPreviewItem[];
    };
    readonly Params: AIDecisionParams;
    readonly ResolveIsolation: (args: {
        readonly Prompt: AIDecisionParams['prompt'];
        readonly Provider?: IMetadataProvider;
        readonly ContextUser?: UserInfo;
        readonly ModelID?: string | null;
        readonly VendorID?: string | null;
        readonly ConfigurationID?: string | null;
        readonly Preview?: ReadonlyArray<ModelSelectionPreviewItem>;
    }) => Promise<{
        readonly IsSecondaryProvider: boolean;
        readonly ModelID: string | null;
        readonly VendorID: string | null;
        readonly AllowedVendorIDs: ReadonlyArray<string>;
        readonly SecondaryPrompts?: ReadonlyArray<{
            readonly ID: string;
            readonly Name?: string | null;
            readonly Status?: string | null;
            readonly TemplateID?: string | null;
        }>;
        readonly RequireCatalogLookup?: boolean;
    }>;
}): Promise<AIDecisionRunResult> {
    const params = input.Params;
    const provider = params.provider;
    let preview: ModelSelectionPreviewItem[] | undefined;
    if (provider && typeof input.Runner.PreviewModelSelection === 'function') {
        try {
            const raw = input.Runner.PreviewModelSelection(params.prompt, params.configurationId, params);
            if (Array.isArray(raw) && raw.length > 0) {
                preview = raw;
            }
        } catch {
            preview = undefined;
        }
    }
    const isolation = await input.ResolveIsolation({
        Prompt: params.prompt,
        Provider: provider,
        ContextUser: params.contextUser,
        ModelID: params.override?.modelId ?? null,
        VendorID: params.override?.vendorId ?? null,
        ConfigurationID: params.configurationId ?? null,
        Preview: preview,
    });
    if (!isolation.IsSecondaryProvider) {
        return input.Runner.ExecuteDecision(params);
    }
    // Astra R15-M6: Validate the decision prompt's authoritative catalog status & TemplateID binding
    // against the secondary provider BEFORE dispatching paid model execution.
    if (provider && params.prompt) {
        await ValidateSecondaryProviderPromptTemplateGraph({
            Prompt: params.prompt,
            Provider: provider,
            ContextUser: params.contextUser,
            SecondaryPrompts: isolation.SecondaryPrompts,
            RequireCatalogLookup: isolation.RequireCatalogLookup,
        });
    }
    if (isolation.ModelID || isolation.VendorID) {
        params.override = {
            ...(params.override ?? {}),
            ...(isolation.ModelID ? { modelId: isolation.ModelID } : {}),
            ...(isolation.VendorID ? { vendorId: isolation.VendorID } : {}),
        };
    }
    // Opus R12-L15: AIDecisionRunner passes State + Questions directly to BaseDecision drivers and
    // does not consume systemPromptOverride; skip dead template pre-rendering on decision calls.
    const result = await input.Runner.ExecuteDecision(params);
    const mismatchMsg = VerifySecondaryPromptExecutionOutcome(params.prompt?.Name ?? 'unknown', isolation, result);
    if (mismatchMsg) {
        return {
            ...result,
            success: false,
            errorMessage: mismatchMsg,
            Answers: {},
        };
    }
    return result;
}

/**
 * Loads `MJ: Artifact Types` strictly from `provider` when `ArtifactMetadataEngine.Instance` is
 * bound to a different database connection, preserving singleton caching on single-DB runs (Astra R13-M2).
 */
export async function LoadProviderScopedArtifactTypes(
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
): Promise<MJArtifactTypeEntity[]> {
    if (!provider || !IsSecondaryProviderRelativeToEngine(ArtifactMetadataEngine.Instance, provider)) {
        await ArtifactMetadataEngine.Instance.Config(false, contextUser, provider);
        return ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
    }
    if (!provider.EntityByName?.('MJ: Artifact Types')) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJArtifactTypeEntity>(
        {
            EntityName: 'MJ: Artifact Types',
            ResultType: 'simple',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `LoadProviderScopedArtifactTypes: failed loading 'MJ: Artifact Types' from secondary provider: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return Array.isArray(res.Results) ? res.Results : [];
}

/**
 * Resolves an artifact type by MIME type + extension from a provider-scoped artifact type registry
 * without falling back to global `ArtifactMetadataEngine.Instance` on secondary providers (Astra R13-M2).
 */
export async function ResolveProviderScopedArtifactTypeForMime(
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
    mimeType: string,
    fileExtension?: string,
): Promise<{ readonly Matched: MJArtifactTypeEntity | undefined; readonly AllTypes: MJArtifactTypeEntity[] }> {
    if (!provider || !IsSecondaryProviderRelativeToEngine(ArtifactMetadataEngine.Instance, provider)) {
        await ArtifactMetadataEngine.Instance.Config(false, contextUser, provider);
        return {
            Matched: ArtifactMetadataEngine.Instance.GetArtifactTypeByMimeType(mimeType, fileExtension),
            AllTypes: ArtifactMetadataEngine.Instance.ArtifactTypes ?? [],
        };
    }
    const allTypes = await LoadProviderScopedArtifactTypes(provider, contextUser);
    const matchers = allTypes.map((t) => ({
        id: t.ID,
        name: t.Name,
        contentType: t.ContentType,
        priority: t.Priority,
        systemSupplied: t.SystemSupplied,
    }));
    const found = ResolveArtifactTypeByMime(matchers, mimeType, fileExtension);
    const matched = found ? allTypes.find((t) => UUIDsEqual(t.ID, found.id)) : undefined;
    return { Matched: matched, AllTypes: allTypes };
}

/**
 * Generates a conversation name and description via the `'Name Conversation'` prompt while
 * isolating secondary providers through the managed secondary prompt wrapper (skipping optional
 * naming cleanly when secondary isolation cannot be established, Astra R13-H4).
 */
export async function GenerateIsolatedConversationName(input: {
    readonly UserMessage: string;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly Scope?: ExecuteAgentParams;
    readonly ResolveCatalogAndIsolation: (args: {
        readonly Provider: IMetadataProvider;
        readonly ContextUser: UserInfo;
        readonly Prompt: AIPromptParams['prompt'];
        readonly ModelID?: string | null;
        readonly VendorID?: string | null;
        readonly ConfigurationID?: string | null;
        readonly Preview?: ReadonlyArray<ModelSelectionPreviewItem>;
    }) => Promise<{
        readonly IsSecondaryProvider: boolean;
        readonly ModelID: string | null;
        readonly VendorID: string | null;
        readonly AllowedVendorIDs: ReadonlyArray<string>;
        readonly SecondaryPrompts?: ReadonlyArray<{
            readonly ID: string;
            readonly Name?: string | null;
            readonly Status?: string | null;
            readonly TemplateID?: string | null;
        }>;
        readonly RequireCatalogLookup?: boolean;
    }>;
    readonly EnsureSecondaryCatalog: (provider: IMetadataProvider, contextUser: UserInfo) => Promise<{ readonly Prompts: ReadonlyArray<AIPromptParams['prompt']> }>;
}): Promise<{ name: string; description: string } | null> {
    try {
        const effectiveProvider = input.Provider ?? input.Scope?.provider;
        const isSecondary = Boolean(effectiveProvider && IsSecondaryProviderRelativeToEngine(AIEngine.Instance, effectiveProvider));

        let prompt: AIPromptParams['prompt'] | undefined;
        if (isSecondary && effectiveProvider) {
            const catalog = await input.EnsureSecondaryCatalog(effectiveProvider, input.ContextUser);
            prompt = (catalog.Prompts ?? []).find((p) => p.Name === 'Name Conversation' && p.Status === 'Active');
        } else {
            await AIEngine.Instance.Config(false, input.ContextUser, effectiveProvider);
            prompt = AIEngine.Instance.Prompts.find((p) => p.Name === 'Name Conversation');
        }

        if (!prompt) {
            LogStatus('Name Conversation prompt not found - using fallback naming');
            return null;
        }

        const promptParams = new AIPromptParams();
        if (input.Scope) {
            Object.assign(promptParams, AgentPromptExecutionScope(input.Scope));
        }
        promptParams.prompt = prompt;
        promptParams.contextUser = input.ContextUser;
        promptParams.UserID = ResolvePromptRunUserID({ ContextUser: input.ContextUser }) ?? undefined;
        promptParams.conversationMessages = [{ role: 'user', content: input.UserMessage }];
        promptParams.provider = effectiveProvider;

        const runner = new AIPromptRunner();
        const result =
            isSecondary && effectiveProvider
                ? await ExecutePromptWithSecondaryIsolation({
                      Runner: runner,
                      Params: promptParams,
                      ResolveIsolation: (args) =>
                          input.ResolveCatalogAndIsolation({
                              Provider: effectiveProvider,
                              ContextUser: input.ContextUser,
                              Prompt: args.Prompt,
                              ModelID: args.ModelID,
                              VendorID: args.VendorID,
                              ConfigurationID: args.ConfigurationID,
                              Preview: args.Preview,
                          }),
                  })
                : await runner.ExecutePrompt(promptParams);

        if (result && result.success && result.result) {
            const parsed = typeof result.result === 'string' ? JSON.parse(result.result) : result.result;
            const { name, description } = parsed as { name?: string; description?: string };
            if (name) {
                LogStatus('Generated conversation name via AI');
                return {
                    name,
                    description: description || '',
                };
            }
        }
        return null;
    } catch (error: unknown) {
        LogError(`Failed to generate conversation name (using fallback): ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
