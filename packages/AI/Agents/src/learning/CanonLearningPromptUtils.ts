/**
 * @fileoverview Shared managed-prompt execution, A2 prompt-run cost/model aggregation, and
 * D33 proposer/judge model-separation helpers for Canon Wave 6 offline learning services
 * (`CanonDreamingCycleService` and `CanonHarnessRefinerService`).
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import {
    AIPromptParams,
    type AIPromptRunResult,
    type MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner, type ModelSelectionPreviewItem } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, UUIDsEqual } from '@memberjunction/global';
import { EscapeUntrustedReviewPromptText } from '../canon/CanonProposalAIReviewer';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from '../canon/CanonGovernanceError';
import {
    CollectOrderedPromptModelIDs,
    CollectOrderedPromptModelSelections,
    IsProviderPromptOverrideCompatible,
    ResolveAndValidateProviderPromptOverride,
    type ProviderScopedModelSelection,
} from './CanonProviderModelBinding';
import {
    AssertSameDatabaseForAgentExecution,
    EnsureProviderScopedAICatalog,
    EnsureProviderScopedActionCatalog,
    GetProviderScopedAIEngine,
    GetProviderScopedActionParams,
    GetProviderScopedActions,
    GetProviderScopedAgentTypes,
    IsEngineBoundToProvider,
    ResolveProviderScopedEffectiveAgentProperties,
    type AgentBaseCatalogEngine,
    type CanonAIEngineCatalog,
    type ProviderScopedAICatalogSnapshot,
} from './CanonProviderCatalogCache';
import {
    RenderSecondaryProviderPromptTemplate,
    RunInProviderCatalogExecutionScope,
    ValidateSecondaryProviderPromptTemplateGraph,
} from './CanonProviderSecondaryTemplate';
export {
    AssertSameDatabaseForAgentExecution,
    EnsureProviderScopedAICatalog,
    EnsureProviderScopedActionCatalog,
    GetProviderScopedAIEngine,
    GetProviderScopedActionParams,
    GetProviderScopedActions,
    GetProviderScopedAgentTypes,
    IsEngineBoundToProvider,
    RenderSecondaryProviderPromptTemplate,
    ResolveProviderScopedEffectiveAgentProperties,
    RunInProviderCatalogExecutionScope,
    type AgentBaseCatalogEngine,
    type CanonAIEngineCatalog,
    type ProviderScopedAICatalogSnapshot,
};

/** Minimal subset of `MJAIPromptRunEntity` inspected for A2 cost and D33 model attribution. */
export type LearningPromptRunSnapshot = Pick<
    MJAIPromptRunEntity,
    'ID' | 'ModelID' | 'VendorID' | 'TotalCost' | 'Cost' | 'DescendantCost'
>;

/** Structured outcome of executing one Canon learning managed prompt through `AIPromptRunner`. */
export interface LearningManagedPromptExecutionResult<T> {
    readonly Parsed: T;
    readonly PromptRun: LearningPromptRunSnapshot | undefined;
    readonly PromptRunID: string | null;
    readonly ModelID: string | null;
    /** Exact USD spend from `MJ: AI Prompt Runs`, or `null` when unknown (A2 fail-closed). */
    readonly CostUSD: number | null;
}

/** Factory creating an `AIPromptRunner` instance (injectable in unit tests; defaults to `new AIPromptRunner()`). */
export type LearningPromptRunnerFactory = () => AIPromptRunner;

/**
 * Typed error thrown by managed Canon prompt executions when the prompt fails or returns
 * malformed output AFTER executing, preserving the exact flushed `PromptRun`, known `CostUSD`,
 * and independent `HasUnknownCost` flag (Astra R4-H2 / Opus R4-M5).
 */
export class LearningPromptExecutionError extends Error {
    public readonly PromptRun: LearningPromptRunSnapshot | undefined;
    public readonly PromptRunID: string | null;
    public readonly CostUSD: number | null;
    public readonly HasUnknownCost: boolean;
    public readonly ModelID: string | null;

    public constructor(
        message: string,
        meta: {
            readonly PromptRun?: LearningPromptRunSnapshot;
            readonly PromptRunID?: string | null;
            readonly CostUSD?: number | null;
            readonly HasUnknownCost?: boolean;
            readonly ModelID?: string | null;
        },
    ) {
        super(message);
        this.name = 'LearningPromptExecutionError';
        this.PromptRun = meta.PromptRun;
        this.PromptRunID = meta.PromptRunID ?? null;
        this.CostUSD = meta.CostUSD ?? null;
        this.HasUnknownCost = meta.HasUnknownCost ?? meta.CostUSD === null;
        this.ModelID = meta.ModelID ?? null;
    }
}

/**
 * Extracts exact USD cost from a persisted `MJAIPromptRunEntity` following the Canon A2 rule:
 * returns `null` when neither `Cost` nor `DescendantCost` is recorded (never treating unknown
 * cost as `$0`).
 */
export function ExtractLearningPromptRunCostUSD(
    promptRun: Pick<MJAIPromptRunEntity, 'TotalCost' | 'Cost' | 'DescendantCost'> | undefined,
): number | null {
    if (!promptRun) {
        return null;
    }
    if (promptRun.Cost == null && promptRun.DescendantCost == null) {
        // When both underlying DB columns are NULL, SQL Server's computed TotalCost evaluates to 0
        // (unknown, NOT free — Canon A2 fail-closed). Only accept a strictly positive TotalCost.
        if (typeof promptRun.TotalCost === 'number' && Number.isFinite(promptRun.TotalCost) && promptRun.TotalCost > 0) {
            return promptRun.TotalCost;
        }
        return null;
    }
    for (const candidate of [promptRun.TotalCost, promptRun.Cost, promptRun.DescendantCost]) {
        if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
            return candidate;
        }
    }
    return null;
}

/**
 * Enforces D33 strict model separation between a proposing/synthesizing model and an independent
 * falsifier or blind judge model. Refuses whenever `judgeModelId` is empty, matches
 * `proposingModelId`, or (when `requireKnownProposer` is true) `proposingModelId` is empty/unknown.
 */
export function AssertDistinctLearningJudgeModel(
    proposingModelId: string | null | undefined,
    judgeModelId: string | null | undefined,
    contextLabel: string,
    requireKnownProposer = false,
): void {
    const judge = judgeModelId?.trim() ?? '';
    if (judge.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: judge/falsifier ModelID is required and cannot be empty (D33 strict model separation).`,
        );
    }
    const proposer = proposingModelId?.trim() ?? '';
    if (requireKnownProposer && proposer.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to execute judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (proposer.length > 0 && UUIDsEqual(proposer, judge)) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: judge/falsifier ModelID ('${judge}') must not equal proposing ModelID ('${proposer}') — independent model required with no fallback (D33).`,
        );
    }
}

/** Looks up an active managed prompt by name from the provider-scoped AI catalog, returning `null` if not configured. */
export async function FindLearningManagedPrompt(
    promptName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
): Promise<MJAIPromptEntityExtended | null> {
    const aiEngine =
        provider && !IsEngineBoundToProvider(AIEngine.Instance, provider)
            ? await EnsureProviderScopedAICatalog(provider, contextUser)
            : GetProviderScopedAIEngine(provider, contextUser);
    if (!aiEngine.Loaded) {
        await aiEngine.Config(false, contextUser, provider);
    }
    const target = promptName.trim().toLowerCase();
    return (
        (aiEngine.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === target && p.Status === 'Active',
        ) ?? null
    );
}

/** Resolves an active managed prompt by name from `AIEngine`. */
export async function ResolveLearningManagedPrompt(
    promptName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
    contextLabel: string,
): Promise<MJAIPromptEntityExtended> {
    const prompt = await FindLearningManagedPrompt(promptName, contextUser, provider);
    if (!prompt) {
        throw new Error(
            `${contextLabel}: active managed prompt '${promptName}' was not found in AIEngine.`,
        );
    }
    return prompt;
}

/**
 * Checks whether the host has enough distinct usable LLM models configured to execute a D33
 * proposer/falsifier pair without falling back to the same model (smart `$0` no-op guard).
 * When the model catalog and `PreviewModelSelection` are available, only credentialed models
 * (`HasCredentials === true`) count as usable — an empty or failed preview treats readiness as
 * unavailable (`false`) rather than falling back to uncredentialed prompt bindings — and verifies
 * that the primary selected proposer has at least one distinct credentialed falsifier so fresh/dev/CI
 * installs with fewer than 2 distinct credentialed models skip cleanly at `$0` instead of failing.
 */
export function HasSufficientDistinctLearningModels(params: {
    readonly SynthesizerPrompt: MJAIPromptEntityExtended;
    readonly FalsifierPrompt: MJAIPromptEntityExtended | null;
    readonly RequireDistinctPair: boolean;
    readonly ExplicitProposerModelID?: string | null;
    readonly ExplicitFalsifierModelID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly Runner: AIPromptRunner;
    readonly Provider?: IMetadataProvider;
    readonly ContextUser?: UserInfo;
}): boolean {
    const isSecondary = Boolean(params.Provider && !IsEngineBoundToProvider(AIEngine.Instance, params.Provider));
    const aiEngine = GetProviderScopedAIEngine(params.Provider, params.ContextUser);
    const hasCatalogPreview =
        Array.isArray(aiEngine.ModelTypes) &&
        aiEngine.ModelTypes.length > 0 &&
        typeof params.Runner.PreviewModelSelection === 'function';
    const isCompatible = (prompt: MJAIPromptEntityExtended, sel: ProviderScopedModelSelection): boolean =>
        IsProviderPromptOverrideCompatible({
            Prompt: prompt,
            ModelID: sel.ModelID,
            VendorID: sel.VendorID,
            ConfigurationID: params.ConfigurationID,
            Provider: params.Provider,
            AIEngineCatalog: aiEngine,
            IsSecondaryProvider: isSecondary,
        });

    const credentialedProposers = CollectOrderedPromptModelSelections(
        params.SynthesizerPrompt, params.Runner, params.ConfigurationID, true, aiEngine, isSecondary,
    ).filter((s) => isCompatible(params.SynthesizerPrompt, s));
    const explicitProposer = params.ExplicitProposerModelID?.trim() || null;
    const proposerPool = explicitProposer
        ? hasCatalogPreview && !credentialedProposers.some((s) => UUIDsEqual(s.ModelID, explicitProposer))
            ? []
            : isCompatible(params.SynthesizerPrompt, { ModelID: explicitProposer, VendorID: null })
              ? [explicitProposer]
              : []
        : credentialedProposers.map((s) => s.ModelID);

    if (proposerPool.length === 0) return false;
    if (!params.RequireDistinctPair) return true;
    if (!params.FalsifierPrompt) return false;

    const credentialedFalsifiers = CollectOrderedPromptModelSelections(
        params.FalsifierPrompt, params.Runner, params.ConfigurationID, true, aiEngine, isSecondary,
    ).filter((s) => isCompatible(params.FalsifierPrompt!, s));
    const explicitFalsifier = params.ExplicitFalsifierModelID?.trim() || null;
    const falsifierPool = explicitFalsifier
        ? hasCatalogPreview && !credentialedFalsifiers.some((s) => UUIDsEqual(s.ModelID, explicitFalsifier))
            ? []
            : isCompatible(params.FalsifierPrompt, { ModelID: explicitFalsifier, VendorID: null })
              ? [explicitFalsifier]
              : []
        : credentialedFalsifiers.map((s) => s.ModelID);

    if (falsifierPool.length === 0) return false;
    const primaryProposer = proposerPool[0];
    return falsifierPool.some((f) => !UUIDsEqual(primaryProposer, f));
}

export function SelectDistinctLearningJudgeModelID(
    prompt: MJAIPromptEntityExtended,
    proposingModelId: string | null | undefined,
    explicitJudgeModelId: string | null | undefined,
    runner: AIPromptRunner,
    contextLabel: string,
    configurationId?: string | null,
    requireKnownProposer = true,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): string {
    const isSecondary = Boolean(provider && !IsEngineBoundToProvider(AIEngine.Instance, provider));
    const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
    const proposer = proposingModelId?.trim() ?? '';
    if (requireKnownProposer && proposer.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to select a judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (explicitJudgeModelId?.trim()) {
        const trimmedExplicit = explicitJudgeModelId.trim();
        AssertDistinctLearningJudgeModel(proposer, trimmedExplicit, contextLabel, requireKnownProposer);
        if (
            Array.isArray(aiEngine.ModelTypes) &&
            aiEngine.ModelTypes.length > 0 &&
            typeof runner.PreviewModelSelection === 'function'
        ) {
            const credentialedIds = CollectOrderedPromptModelIDs(prompt, runner, configurationId, true, aiEngine, isSecondary);
            if (!credentialedIds.some((id) => UUIDsEqual(id, trimmedExplicit))) {
                throw new CanonGovernanceError(
                    'MODEL_SEPARATION_VIOLATION',
                    `${contextLabel}: explicit judge/falsifier model '${trimmedExplicit}' is not an active credentialed model on prompt '${prompt.Name}' (Astra R3-H6).`,
                );
            }
        }
        return trimmedExplicit;
    }

    const orderedSelections = CollectOrderedPromptModelSelections(prompt, runner, configurationId, true, aiEngine, isSecondary)
        .filter((s) =>
            IsProviderPromptOverrideCompatible({
                Prompt: prompt,
                ModelID: s.ModelID,
                VendorID: s.VendorID,
                ConfigurationID: configurationId,
                Provider: provider,
                AIEngineCatalog: aiEngine,
                IsSecondaryProvider: isSecondary,
            }),
        );
    const eligible = proposer.length > 0
        ? orderedSelections.filter((s) => !UUIDsEqual(s.ModelID, proposer))
        : orderedSelections;

    if (eligible.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: no active judge/falsifier model on prompt '${prompt.Name}' is distinct from proposing ModelID '${proposer || 'unknown'}' (D33).`,
        );
    }
    AssertDistinctLearningJudgeModel(proposer, eligible[0].ModelID, contextLabel, requireKnownProposer);
    return eligible[0].ModelID;
}

/** Variant of {@link SelectDistinctLearningJudgeModelID} also returning the matched provider `VendorID` (Astra R9-H4). */
export function SelectDistinctLearningJudgeModelSelection(
    prompt: MJAIPromptEntityExtended,
    proposingModelId: string | null | undefined,
    explicitJudgeModelId: string | null | undefined,
    runner: AIPromptRunner,
    contextLabel: string,
    configurationId?: string | null,
    requireKnownProposer = false,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): ProviderScopedModelSelection {
    const modelId = SelectDistinctLearningJudgeModelID(
        prompt, proposingModelId, explicitJudgeModelId, runner, contextLabel, configurationId, requireKnownProposer, provider, contextUser,
    );
    const isSecondary = Boolean(provider && !IsEngineBoundToProvider(AIEngine.Instance, provider));
    const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
    const matched = CollectOrderedPromptModelSelections(prompt, runner, configurationId, true, aiEngine, isSecondary)
        .find((s) => UUIDsEqual(s.ModelID, modelId));
    return { ModelID: modelId, VendorID: matched?.VendorID ?? null };
}

/**
 * Executes a managed learning prompt through `AIPromptRunner`, flushes pending prompt-run saves,
 * parses the structured JSON payload, and returns the exact `MJ: AI Prompt Runs` snapshot.
 */
export async function ExecuteLearningManagedPrompt<T>(input: {
    readonly Prompt: MJAIPromptEntityExtended;
    readonly Data: Record<string, unknown>;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly ModelID?: string | null;
    readonly VendorID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly RunnerFactory?: LearningPromptRunnerFactory;
    readonly AbortSignal?: AbortSignal;
    readonly ContextLabel: string;
}): Promise<LearningManagedPromptExecutionResult<T>> {
    AssertCanonOperationNotAborted(input.AbortSignal, input.ContextLabel);
    const isSecondary = Boolean(input.Provider && !IsEngineBoundToProvider(AIEngine.Instance, input.Provider));
    const aiEngine = isSecondary && input.Provider
        ? await EnsureProviderScopedAICatalog(input.Provider, input.ContextUser)
        : GetProviderScopedAIEngine(input.Provider, input.ContextUser);
    const runner = input.RunnerFactory ? input.RunnerFactory() : new AIPromptRunner();
    const promptParams = new AIPromptParams();
    promptParams.prompt = input.Prompt;
    promptParams.contextUser = input.ContextUser;
    if (input.Provider) {
        promptParams.provider = input.Provider;
    }
    if (input.ConfigurationID) {
        promptParams.configurationId = input.ConfigurationID;
    }
    if (input.AbortSignal) {
        promptParams.cancellationToken = input.AbortSignal;
    }
    promptParams.attemptJSONRepair = true;
    promptParams.skipValidation = false;
    promptParams.templateAutoescape = false;
    promptParams.data = input.Data;

    let previewForSecondary: ModelSelectionPreviewItem[] | undefined;
    if (isSecondary && !input.ModelID?.trim() && typeof runner.PreviewModelSelection === 'function') {
        try {
            const rawPreview = runner.PreviewModelSelection(input.Prompt, input.ConfigurationID ?? undefined, promptParams);
            if (Array.isArray(rawPreview) && rawPreview.length > 0) previewForSecondary = rawPreview;
        } catch {
            previewForSecondary = undefined;
        }
    }
    const validatedBinding = ResolveAndValidateProviderPromptOverride({
        Prompt: input.Prompt,
        ModelID: input.ModelID,
        VendorID: input.VendorID,
        ConfigurationID: input.ConfigurationID,
        Provider: input.Provider,
        AIEngineCatalog: aiEngine,
        IsSecondaryProvider: isSecondary,
        Preview: previewForSecondary,
    });
    if (validatedBinding.ModelID || validatedBinding.VendorID) {
        promptParams.override = {
            ...(validatedBinding.ModelID ? { modelId: validatedBinding.ModelID } : {}),
            ...(validatedBinding.VendorID ? { vendorId: validatedBinding.VendorID } : {}),
        };
    }
    if (isSecondary && input.Provider) {
        await ValidateSecondaryProviderPromptTemplateGraph({
            Prompt: input.Prompt,
            Provider: input.Provider,
            ContextUser: input.ContextUser,
            SecondaryPrompts: aiEngine.Prompts ?? [],
            RequireCatalogLookup: true,
        });
        const isRealNativeRunner =
            runner instanceof AIPromptRunner && runner.ExecutePrompt === AIPromptRunner.prototype.ExecutePrompt;
        if (!isRealNativeRunner && input.Prompt.TemplateID) {
            const rendered = await RenderSecondaryProviderPromptTemplate({
                Prompt: input.Prompt,
                Provider: input.Provider,
                ContextUser: input.ContextUser,
                Data: input.Data,
                Autoescape: false,
            });
            if (rendered !== undefined) {
                promptParams.systemPromptOverride = rendered;
            }
        }
    }

    let runResult: AIPromptRunResult<T>;
    try {
        runResult = await runner.ExecutePrompt<T>(promptParams);
    } catch (execErr: unknown) {
        if (execErr instanceof CanonGovernanceError) {
            throw execErr;
        }
        const detail = execErr instanceof Error ? execErr.message : String(execErr);
        // Astra R3-H3 / R11-M5: A thrown ExecutePrompt call after dispatch began may have already
        // incurred remote vendor billing even when cancelled; ALWAYS preserve unknown cost (A2).
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' threw during execution: ${detail}`,
            { CostUSD: null, HasUnknownCost: true, ModelID: input.ModelID ?? null },
        );
    }

    // Astra R3-H3: Capture prompt-run identity and cost IMMEDIATELY after ExecutePrompt returns
    // BEFORE FlushPendingSaves, cancellation checks, or JSON parsing so post-execution failures
    // NEVER lose spend accounting.
    const promptRun = runResult.promptRun;
    const promptRunId = promptRun?.ID?.trim() || null;
    const actualModelId =
        promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        null;
    const preFlushCostUSD = ExtractLearningPromptRunCostUSD(promptRun);

    if (typeof runner.FlushPendingSaves === 'function') {
        try {
            await runner.FlushPendingSaves();
        } catch (flushErr: unknown) {
            const detail = flushErr instanceof Error ? flushErr.message : String(flushErr);
            const postFlushCostUSD = ExtractLearningPromptRunCostUSD(promptRun) ?? preFlushCostUSD;
            throw new LearningPromptExecutionError(
                `${input.ContextLabel}: FlushPendingSaves failed after managed prompt '${input.Prompt.Name}' (promptRunId=${promptRunId ?? 'none'}): ${detail}`,
                {
                    PromptRun: promptRun,
                    PromptRunID: promptRunId,
                    CostUSD: postFlushCostUSD,
                    ModelID: actualModelId,
                },
            );
        }
    }
    const costUSD = ExtractLearningPromptRunCostUSD(promptRun) ?? preFlushCostUSD;
    const actualVendorId = promptRun?.VendorID?.trim() || runResult.modelInfo?.vendorId?.trim() || null;
    // Astra R13-L1: On failed runs with partial/missing metadata, only flag an explicit model/vendor
    // divergence so the real upstream timeout/provider failure is never masked by a binding error.
    if (isSecondary) {
        const modelDiverged = runResult.success
            ? Boolean(validatedBinding.ModelID && (!actualModelId || !UUIDsEqual(actualModelId, validatedBinding.ModelID)))
            : Boolean(validatedBinding.ModelID && actualModelId && !UUIDsEqual(actualModelId, validatedBinding.ModelID));
        const vendorDiverged = runResult.success
            ? Boolean(
                  validatedBinding.AllowedVendorIDs.length > 0 &&
                      (!actualVendorId || !validatedBinding.AllowedVendorIDs.some((vid) => UUIDsEqual(vid, actualVendorId))),
              )
            : Boolean(
                  validatedBinding.AllowedVendorIDs.length > 0 &&
                      actualVendorId &&
                      !validatedBinding.AllowedVendorIDs.some((vid) => UUIDsEqual(vid, actualVendorId)),
              );
        if (modelDiverged) {
            throw new LearningPromptExecutionError(
                `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' executed on ModelID '${actualModelId ?? 'missing'}' instead of required provider-scoped ModelID '${validatedBinding.ModelID}'.`,
                { PromptRun: promptRun, PromptRunID: promptRunId, CostUSD: costUSD, ModelID: actualModelId },
            );
        }
        if (vendorDiverged) {
            throw new LearningPromptExecutionError(
                `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' executed on VendorID '${actualVendorId ?? 'missing'}' outside provider-scoped binding [${validatedBinding.AllowedVendorIDs.join(', ')}].`,
                { PromptRun: promptRun, PromptRunID: promptRunId, CostUSD: costUSD, ModelID: actualModelId },
            );
        }
    }
    if (input.AbortSignal?.aborted) {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: cancelled after managed prompt '${input.Prompt.Name}' executed (promptRunId=${promptRunId ?? 'none'}).`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    if (!runResult.success) {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' failed (promptRunId=${promptRunId ?? 'none'}): ${runResult.errorMessage ?? 'unknown error'}`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    const parsed: T | null =
        typeof runResult.result === 'string'
            ? CleanAndParseJSON<T>(runResult.result)
            : runResult.result != null
              ? runResult.result
              : typeof runResult.rawResult === 'string'
                ? CleanAndParseJSON<T>(runResult.rawResult)
                : null;

    if (!parsed || typeof parsed !== 'object') {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' returned empty or non-JSON output (promptRunId=${promptRunId ?? 'none'}).`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    return {
        Parsed: parsed,
        PromptRun: promptRun,
        PromptRunID: promptRunId,
        ModelID: actualModelId,
        CostUSD: costUSD,
    };
}

/** Escapes untrusted text before embedding it inside `<<<BEGIN_UNTRUSTED_*>>>` prompt blocks. */
export function EscapeLearningPromptUntrustedText(value: string | null | undefined): string {
    return EscapeUntrustedReviewPromptText(value);
}

/**
 * Ensures secondary-provider model/vendor isolation BEFORE any non-learning caller (such as Inbox
 * Tier 2 Decision / Tier 3 General LLM / Smart Override) transmits tenant content to a runner whose
 * candidate builder reads global `AIEngine.Instance` (Astra R10-H3).
 */
export async function ResolveSecondaryProviderPromptIsolation(input: {
    readonly Prompt: Pick<MJAIPromptEntityExtended, 'ID' | 'Name'>;
    readonly Provider?: IMetadataProvider;
    readonly ContextUser?: UserInfo;
    readonly ModelID?: string | null;
    readonly VendorID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly Preview?: ReadonlyArray<ModelSelectionPreviewItem>;
}): Promise<{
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
}> {
    const isSecondary = Boolean(input.Provider && !IsEngineBoundToProvider(AIEngine.Instance, input.Provider));
    if (!isSecondary) {
        return { IsSecondaryProvider: false, ModelID: null, VendorID: null, AllowedVendorIDs: [] };
    }
    const catalog = await EnsureProviderScopedAICatalog(input.Provider, input.ContextUser);
    const validated = ResolveAndValidateProviderPromptOverride({
        Prompt: input.Prompt,
        ModelID: input.ModelID,
        VendorID: input.VendorID,
        ConfigurationID: input.ConfigurationID,
        Provider: input.Provider,
        AIEngineCatalog: catalog,
        IsSecondaryProvider: true,
        Preview: input.Preview,
    });
    return {
        IsSecondaryProvider: true,
        ...validated,
        SecondaryPrompts: catalog.Prompts ?? [],
        RequireCatalogLookup: true,
    };
}

/**
 * Configures the executing provider's AI catalog: calls `AIEngine.Instance.Config` only for
 * primary/default runs and loads the provider-scoped secondary catalog whenever `provider` is set.
 */
export async function EnsureAgentExecutionCatalog(
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
): Promise<CanonAIEngineCatalog> {
    if (!provider || IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        await AIEngine.Instance.Config(false, contextUser);
        return provider ? EnsureProviderScopedAICatalog(provider, contextUser) : AIEngine.Instance;
    }
    return EnsureProviderScopedAICatalog(provider, contextUser);
}

/** Rounds accumulated USD totals to 6 decimal places to eliminate floating-point drift. */
export function RoundCostUSD(amount: number): number {
    return Math.round(amount * 1_000_000) / 1_000_000;
}
