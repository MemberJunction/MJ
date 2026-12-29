/**
 * @fileoverview Production managed-prompt counterfactual responder, cross-vendor pairwise judge,
 * and end-to-end proposal replay orchestration (Wave 5 Slice 5.5 / D34 / Findings 606, 1179,
 * 1181, 1186–1193, Decisions A64 & A65).
 *
 * @module @memberjunction/ai-agents
 */

import {
    CompositeKey,
    LogError,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    AssertProposalTargetsNotRetracted,
    GraphEngine,
    IsUserProposerOfProposal,
    PROPOSAL_LEDGER_ENTITY,
    ResolveAuthoritativeProposalTargetGraphIDs,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { AIPromptParams, type AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CanonContextResolver } from './CanonContextResolver';
import { AssertGraphIsAuthoritativeCanonGraph } from './CanonGraphClassification';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';
import { IsOwnerOrSystemUser } from './CanonGovernanceRequestHelpers';
import { EscapeUntrustedReviewPromptText } from './CanonProposalAIReviewer';
import {
    EnsureProviderScopedAICatalog,
    ExtractLearningPromptRunCostUSD,
    GetProviderScopedAIEngine,
    IsEngineBoundToProvider,
    LearningPromptExecutionError,
    RenderSecondaryProviderPromptTemplate,
} from '../learning/CanonLearningPromptUtils';
import {
    GetActiveInferenceModelVendorsForModel,
    ResolveAndValidateProviderPromptOverride,
} from '../learning/CanonProviderModelBinding';
import {
    LoadPastDecisionReplayTrials,
    type LoadPastDecisionReplayTrialsResult,
} from './CanonReplayTrialLoader';
import {
    CANON_REPLAY_JUDGE_PROMPT_NAME,
    CANON_REPLAY_RESPONDER_PROMPT_NAME,
    ResolveExcludedProposingVendorsForReplay,
    VerifyProposalByReplay,
    type CanonReplayJudgeChoice,
    type CanonReplayJudgeInput,
    type CanonReplayJudgeOutput,
    type CanonReplayResponderInput,
    type CanonReplayResponderOutput,
    type ICanonReplayJudge,
    type ICanonReplayResponder,
    type VerifyProposalByReplayResult,
} from './CanonReplayVerifier';

function normalizeVendor(vendor: string | null | undefined): string {
    return (vendor ?? '').trim().toLowerCase();
}

function resolveVendorById(
    vendorId: string | null | undefined,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): string {
    if (!vendorId) return '';
    const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
    for (const v of aiEngine.Vendors ?? []) {
        if (v.ID && v.Name && UUIDsEqual(v.ID, vendorId)) {
            return v.Name;
        }
    }
    return '';
}

function resolveVendorForCatalogModel(
    modelId: string | null | undefined,
    vendorId?: string | null,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): string {
    const direct = resolveVendorById(vendorId, provider, contextUser);
    if (direct) return direct;
    if (modelId) {
        const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
        const mv = GetActiveInferenceModelVendorsForModel(aiEngine, modelId)[0];
        if (mv?.Vendor) return mv.Vendor;
        if (mv?.VendorID) {
            const byMv = resolveVendorById(mv.VendorID, provider, contextUser);
            if (byMv) return byMv;
        }
    }
    return '';
}

function resolveActualExecutedModelAndVendor<T>(
    runResult: AIPromptRunResult<T>,
    contextLabel: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    allowedVendorIds?: ReadonlyArray<string>,
    expectedModelId?: string | null,
): { readonly ModelID: string; readonly VendorName: string } {
    const actualModelId =
        runResult.promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        '';
    const actualVendorId =
        runResult.promptRun?.VendorID?.trim() ||
        runResult.modelSelectionInfo?.vendorSelected?.ID?.trim() ||
        '';
    if (!actualModelId) {
        throw new Error(`${contextLabel}: prompt run did not report an actual executed ModelID (Finding 1181).`);
    }
    if (!actualVendorId) {
        throw new Error(`${contextLabel}: prompt run did not report an actual executed VendorID for ModelID '${actualModelId}' (Finding 1193).`);
    }
    if (expectedModelId && !UUIDsEqual(actualModelId, expectedModelId)) {
        throw new Error(`${contextLabel}: executed ModelID '${actualModelId}' does not match required provider-scoped ModelID '${expectedModelId}'.`);
    }
    if (allowedVendorIds && allowedVendorIds.length > 0 && !allowedVendorIds.some((vid) => UUIDsEqual(vid, actualVendorId))) {
        throw new Error(`${contextLabel}: executed VendorID '${actualVendorId}' is outside provider-approved inference vendors [${allowedVendorIds.join(', ')}].`);
    }
    const vendorName = resolveVendorById(actualVendorId, provider, contextUser);
    if (!vendorName) {
        throw new Error(`${contextLabel}: could not resolve AI Vendor name for actual executed VendorID '${actualVendorId}' (Finding 1181).`);
    }
    return { ModelID: actualModelId, VendorName: vendorName };
}

const PRE_DISPATCH_ZERO_COST_ERROR_PATTERN =
    /no api key|missing.*api key|credential|not configured|model.*not found|vendor.*not found|no usable.*model|prompt.*not found/i;

/**
 * Returns `true` ONLY when a failed `ExecutePrompt` attempt positively establishes `$0` pre-dispatch
 * failure (Astra R5-H10). Any post-dispatch failure (timeout, transport error, missing/indeterminate
 * cost, or positive token/cost usage) returns `false` so replay stops immediately with `HasUnknownCost`
 * instead of silently retrying another paid model.
 */
function isConfirmedZeroCostPreDispatchFailure<T>(attempt: AIPromptRunResult<T>): boolean {
    const pr = attempt.promptRun;
    if (pr) {
        const extracted = ExtractLearningPromptRunCostUSD(pr);
        if (extracted !== 0) {
            return false; // Either positive cost OR null (unknown cost — never retry!)
        }
        const tokens = Number(pr.TokensUsed ?? 0);
        const tokensPrompt = Number(pr.TokensPrompt ?? 0);
        const tokensCompletion = Number(pr.TokensCompletion ?? 0);
        return (
            Number.isFinite(tokens) &&
            tokens === 0 &&
            Number.isFinite(tokensPrompt) &&
            tokensPrompt === 0 &&
            Number.isFinite(tokensCompletion) &&
            tokensCompletion === 0
        );
    }
    const errMsg = (attempt.errorMessage ?? '').trim();
    return errMsg.length > 0 && PRE_DISPATCH_ZERO_COST_ERROR_PATTERN.test(errMsg);
}

async function flushRunnerSavesSafely(runner: AIPromptRunner): Promise<void> {
    if (typeof runner.FlushPendingSaves === 'function') {
        await runner.FlushPendingSaves();
    }
}

function resolveVendorIdByName(
    vendorName: string | null | undefined,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): string | undefined {
    const normalized = normalizeVendor(vendorName);
    if (!normalized) return undefined;
    const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
    for (const v of aiEngine.Vendors ?? []) {
        if (v.ID && v.Name && normalizeVendor(v.Name) === normalized) {
            return v.ID;
        }
    }
    return undefined;
}

interface CandidateModelSelection {
    readonly ModelID: string;
    readonly VendorID?: string;
    readonly VendorName: string;
}

function candidateSelectionKey(modelId: string, vendorId?: string): string {
    return `${modelId.trim().toLowerCase()}::${(vendorId ?? '').trim().toLowerCase()}`;
}

function appendUniqueCandidate(
    target: CandidateModelSelection[],
    seen: Set<string>,
    candidate: CandidateModelSelection,
): void {
    const key = candidateSelectionKey(candidate.ModelID, candidate.VendorID);
    if (seen.has(key)) {
        return;
    }
    seen.add(key);
    target.push(candidate);
}

function collectCredentialedPreviewCandidates(
    prompt: NonNullable<(typeof AIEngine.Instance.Prompts)[number]>,
    excluded: ReadonlySet<string>,
    allowedBindings: ReadonlyArray<CandidateModelSelection>,
    runner?: AIPromptRunner,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): { readonly HasPreview: boolean; readonly Candidates: CandidateModelSelection[] } {
    if (!runner || typeof runner.PreviewModelSelection !== 'function' || allowedBindings.length === 0) {
        return { HasPreview: false, Candidates: [] };
    }
    const rawPreview = runner.PreviewModelSelection(prompt);
    if (!Array.isArray(rawPreview) || rawPreview.length === 0) {
        return { HasPreview: false, Candidates: [] };
    }
    const isSecondaryProvider = Boolean(provider && !IsEngineBoundToProvider(AIEngine.Instance, provider));
    const allowedByKey = new Map<string, CandidateModelSelection>();
    for (const b of allowedBindings) {
        allowedByKey.set(`${NormalizeUUID(b.ModelID)}::${normalizeVendor(b.VendorName)}`, b);
    }
    const out: CandidateModelSelection[] = [];
    const seen = new Set<string>();
    const vendorsById = IndexByUUID(GetProviderScopedAIEngine(provider, contextUser).Vendors ?? []);
    for (const item of rawPreview) {
        const rawVendorId = (item as { readonly VendorID?: string | null }).VendorID?.trim() || undefined;
        const resolvedVendorName =
            item.VendorName?.trim() ||
            (rawVendorId ? vendorsById.Get(rawVendorId)?.Name?.trim() : undefined) ||
            '';
        if (!item.HasCredentials || !resolvedVendorName || excluded.has(normalizeVendor(resolvedVendorName))) {
            continue;
        }
        const binding = allowedByKey.get(`${NormalizeUUID(item.ModelID)}::${normalizeVendor(resolvedVendorName)}`);
        if (!binding) continue;
        const vendorId = binding.VendorID ?? rawVendorId ?? resolveVendorIdByName(resolvedVendorName, provider, contextUser);
        if (isSecondaryProvider && !vendorId) continue;
        appendUniqueCandidate(out, seen, { ModelID: item.ModelID, VendorID: vendorId, VendorName: resolvedVendorName });
    }
    return { HasPreview: true, Candidates: out };
}

async function resolvePromptAndCandidateModels(
    promptName: string,
    contextUser: UserInfo,
    options?: {
        readonly ModelID?: string;
        readonly ExcludedVendors?: readonly string[];
        readonly PreviewRunner?: AIPromptRunner;
        readonly Provider?: IMetadataProvider;
    },
): Promise<{
    readonly Prompt: NonNullable<(typeof AIEngine.Instance.Prompts)[number]>;
    readonly Candidates: readonly CandidateModelSelection[];
}> {
    const isSecondary = Boolean(options?.Provider && !IsEngineBoundToProvider(AIEngine.Instance, options.Provider));
    const aiEngine = isSecondary && options?.Provider
        ? await EnsureProviderScopedAICatalog(options.Provider, contextUser)
        : GetProviderScopedAIEngine(options?.Provider, contextUser);
    if (!aiEngine.Loaded) { await aiEngine.Config(false, contextUser, options?.Provider); }
    const prompt = (aiEngine.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
    );
    if (!prompt) {
        throw new Error(`CanonReplayVerifier: managed prompt '${promptName}' not found in AIEngine.`);
    }
    const excluded = new Set((options?.ExcludedVendors ?? []).map(normalizeVendor).filter((v) => v.length > 0));

    if (options?.ModelID) {
        const vendor = resolveVendorForCatalogModel(options.ModelID, undefined, options?.Provider, contextUser);
        if (!vendor) {
            throw new Error(`CanonReplayVerifier: could not resolve AI Vendor for ModelID '${options.ModelID}'.`);
        }
        if (excluded.has(normalizeVendor(vendor))) {
            throw new Error(`CanonReplayVerifier: ModelID '${options.ModelID}' belongs to excluded vendor '${vendor}'.`);
        }
        const matchingPm = (aiEngine.PromptModels ?? []).find(
            (pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && UUIDsEqual(pm.ModelID, options.ModelID!),
        );
        const vendorId = matchingPm?.VendorID ?? resolveVendorIdByName(vendor, options?.Provider, contextUser);
        return {
            Prompt: prompt,
            Candidates: [{ ModelID: options.ModelID, VendorID: vendorId ?? undefined, VendorName: vendor }],
        };
    }

    const activePromptModels = (aiEngine.PromptModels ?? [])
        .filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && Boolean(pm.ModelID))
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

    const scopedBindings: CandidateModelSelection[] = [];
    const seenBindings = new Set<string>();
    for (const pm of activePromptModels) {
        const vendor = resolveVendorForCatalogModel(pm.ModelID, pm.VendorID, options?.Provider, contextUser);
        if (!vendor || excluded.has(normalizeVendor(vendor))) continue;
        appendUniqueCandidate(scopedBindings, seenBindings, {
            ModelID: pm.ModelID,
            VendorID: pm.VendorID ?? resolveVendorIdByName(vendor, options?.Provider, contextUser),
            VendorName: vendor,
        });
    }

    const previewResult = collectCredentialedPreviewCandidates(
        prompt, excluded, scopedBindings, options?.PreviewRunner, options?.Provider, contextUser,
    );
    // Astra R10-H2: When PreviewModelSelection returns candidates, NEVER append rejected bindings!
    const candidates: CandidateModelSelection[] = previewResult.HasPreview ? previewResult.Candidates : [];
    if (!previewResult.HasPreview) {
        const seen = new Set<string>();
        const seenModelIds = new UUIDSet();
        for (const binding of scopedBindings) {
            if (!seenModelIds.Has(binding.ModelID)) {
                seenModelIds.Add(binding.ModelID);
                appendUniqueCandidate(candidates, seen, binding);
            }
        }
    }

    if (candidates.length > 0) {
        return { Prompt: prompt, Candidates: candidates };
    }

    throw new Error(
        `CanonReplayVerifier: no active credentialed model on prompt '${promptName}' satisfies cross-vendor separation (excluded: ${Array.from(excluded).join(', ') || 'none'}).`,
    );
}

/** Options for {@link ManagedPromptCanonReplayResponder} (D34 / Findings 606, 1179, 1181, 1188). */
export interface ManagedPromptCanonReplayResponderOptions {
    readonly GraphName?: string;
    readonly GraphNames?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
    readonly Resolver?: CanonContextResolver;
    readonly RunnerFactory?: () => AIPromptRunner;
    readonly Provider?: IMetadataProvider;
}

function rethrowReplayPromptExecutionError(
    execErr: unknown, label: string, modelId: string, abortSignal?: AbortSignal,
): never {
    if (execErr instanceof CanonGovernanceError) throw execErr;
    if (abortSignal?.aborted) {
        if (execErr instanceof LearningPromptExecutionError) {
            throw new CanonGovernanceError('CANCELLED', execErr.message, `${label} cancelled by AbortSignal.`, execErr.CostUSD ?? undefined, execErr.HasUnknownCost || undefined);
        }
        throw new CanonGovernanceError('CANCELLED', execErr instanceof Error ? execErr.message : String(execErr), `${label} cancelled by AbortSignal.`, undefined, true);
    }
    if (execErr instanceof LearningPromptExecutionError) throw execErr;
    throw new LearningPromptExecutionError(`${label}: prompt execution threw (${execErr instanceof Error ? execErr.message : String(execErr)}).`, { CostUSD: null, HasUnknownCost: true, ModelID: modelId });
}

/**
 * Production {@link ICanonReplayResponder}: resolves ONLY Approved Canon concepts via
 * {@link CanonContextResolver.Resolve} (`IncludeProposed: false`, never admitting unrelated
 * pending proposals per Finding 1179), appends ONLY `input.CandidateConceptText` when
 * `input.IncludeCandidate === true`, honors `input.PinnedModelID` so both arms execute on the
 * exact same model (Finding 1188), and returns actual executed model/vendor from `promptRun`.
 */
export class ManagedPromptCanonReplayResponder implements ICanonReplayResponder {
    private readonly options: ManagedPromptCanonReplayResponderOptions;

    public constructor(options: ManagedPromptCanonReplayResponderOptions = {}) {
        this.options = options;
    }

    public async ProduceAnswer(input: CanonReplayResponderInput): Promise<CanonReplayResponderOutput> {
        AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayResponder');
        const resolver = this.options.Resolver ?? new CanonContextResolver();
        const provider = this.options.Provider ?? input.Provider ?? input.ContextUser?.OwningProvider;
        const resolved = await resolver.Resolve({
            Question: input.Trial.Question,
            GraphName: this.options.GraphName,
            GraphNames: this.options.GraphNames,
            IncludeProposed: false,
            EmitGapAlerts: false,
            ContextUser: input.ContextUser,
            Provider: provider,
        });

        let canonContext = resolved.PromptText.trim();
        if (input.IncludeCandidate && input.CandidateConceptText) {
            const candidateSnippet = input.CandidateConceptText.trim();
            if (candidateSnippet) {
                canonContext = canonContext
                    ? `${canonContext}\n\n### Candidate Canon Concept\n${candidateSnippet}`
                    : `### Candidate Canon Concept\n${candidateSnippet}`;
            }
        }

        const promptName = this.options.PromptName ?? CANON_REPLAY_RESPONDER_PROMPT_NAME;
        const previewRunner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
        const { Prompt, Candidates } = await resolvePromptAndCandidateModels(promptName, input.ContextUser, {
            ModelID: input.PinnedModelID ?? this.options.ModelID,
            PreviewRunner: previewRunner,
            Provider: provider,
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            canonContext: EscapeUntrustedReviewPromptText(canonContext),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
        };

        const isSecondary = Boolean(provider && !IsEngineBoundToProvider(AIEngine.Instance, provider));
        const scopedCatalog = GetProviderScopedAIEngine(provider, input.ContextUser);
        let lastError = 'empty response';
        let lastValidationErr: CanonGovernanceError | null = null;
        for (const candidate of Candidates) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayResponder');
            let validated: ReturnType<typeof ResolveAndValidateProviderPromptOverride>;
            try {
                validated = ResolveAndValidateProviderPromptOverride({
                    Prompt, ModelID: candidate.ModelID, VendorID: candidate.VendorID ?? null,
                    Provider: provider, AIEngineCatalog: scopedCatalog, IsSecondaryProvider: isSecondary,
                });
            } catch (valErr: unknown) {
                if (valErr instanceof CanonGovernanceError) { lastValidationErr = valErr; lastError = valErr.message; continue; }
                throw valErr;
            }
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            if (provider) promptParams.provider = provider;
            promptParams.override = validated.VendorID
                ? { modelId: validated.ModelID ?? candidate.ModelID, vendorId: validated.VendorID }
                : { modelId: validated.ModelID ?? candidate.ModelID };
            promptParams.data = promptData;
            if (input.AbortSignal) promptParams.cancellationToken = input.AbortSignal;
            if (isSecondary && provider && Prompt.TemplateID) {
                const rendered = await RenderSecondaryProviderPromptTemplate({ Prompt, Provider: provider, ContextUser: input.ContextUser, Data: promptData, Autoescape: false });
                if (rendered !== undefined) promptParams.systemPromptOverride = rendered;
            }

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            let res: AIPromptRunResult<unknown>;
            try {
                res = await runner.ExecutePrompt(promptParams);
            } catch (execErr: unknown) {
                rethrowReplayPromptExecutionError(execErr, 'ManagedPromptCanonReplayResponder', candidate.ModelID, input.AbortSignal);
            }
            try {
                await flushRunnerSavesSafely(runner);
            } catch (flushErr: unknown) {
                const flushedCost = ExtractLearningPromptRunCostUSD(res.promptRun);
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonReplayResponder: FlushPendingSaves failed (${flushErr instanceof Error ? flushErr.message : String(flushErr)}).`,
                    { PromptRun: res.promptRun, PromptRunID: res.promptRun?.ID ?? null, CostUSD: flushedCost, HasUnknownCost: flushedCost === null, ModelID: res.promptRun?.ModelID ?? candidate.ModelID },
                );
            }
            const callCostUSD = ExtractLearningPromptRunCostUSD(res.promptRun);
            if (input.AbortSignal?.aborted) {
                throw new CanonGovernanceError(
                    'CANCELLED', 'ManagedPromptCanonReplayResponder: operation cancelled by AbortSignal after prompt execution.',
                    'ManagedPromptCanonReplayResponder cancelled by AbortSignal.', callCostUSD ?? undefined, callCostUSD === null,
                );
            }
            if (!res.success || !res.rawResult?.trim()) {
                lastError = res.errorMessage ?? 'empty response';
                LogError(`ManagedPromptCanonReplayResponder: candidate ModelID '${candidate.ModelID}' failed (${lastError}).`);
                if (!isConfirmedZeroCostPreDispatchFailure(res)) {
                    throw new LearningPromptExecutionError(`ManagedPromptCanonReplayResponder: prompt execution failed (${lastError}).`, {
                        PromptRun: res.promptRun, PromptRunID: res.promptRun?.ID ?? null, CostUSD: callCostUSD, HasUnknownCost: callCostUSD === null, ModelID: res.promptRun?.ModelID ?? candidate.ModelID,
                    });
                }
                continue;
            }
            try {
                const executed = resolveActualExecutedModelAndVendor(
                    res, 'ManagedPromptCanonReplayResponder', provider, input.ContextUser,
                    validated.AllowedVendorIDs, isSecondary ? validated.ModelID : null,
                );
                return {
                    Answer: res.rawResult.trim(),
                    ModelID: executed.ModelID,
                    Vendor: executed.VendorName,
                    PromptRunID: res.promptRun?.ID ?? null,
                    CostUSD: callCostUSD,
                };
            } catch (metaErr: unknown) {
                const detail = metaErr instanceof Error ? metaErr.message : String(metaErr);
                throw new LearningPromptExecutionError(detail, {
                    PromptRun: res.promptRun,
                    PromptRunID: res.promptRun?.ID ?? null,
                    CostUSD: callCostUSD,
                    HasUnknownCost: callCostUSD === null,
                    ModelID: res.promptRun?.ModelID ?? candidate.ModelID,
                });
            }
        }
        if (lastValidationErr) throw lastValidationErr;
        throw new Error(`ManagedPromptCanonReplayResponder: prompt execution failed (${lastError}).`);
    }
}

/** Options for {@link ManagedPromptCanonReplayJudge} (D34 / Findings 606, 1181, 1193). */
export interface ManagedPromptCanonReplayJudgeOptions {
    /** Vendors that MUST NOT be selected as the judge (merged with `input.ExcludedVendors`). */
    readonly ExcludedVendors?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
    readonly RunnerFactory?: () => AIPromptRunner;
}

interface ParsedReplayJudgePayload {
    readonly winner?: string;
    readonly Winner?: string;
    readonly rationale?: string;
    readonly Rationale?: string;
}

/**
 * Production cross-vendor {@link ICanonReplayJudge}: requires at least one excluded vendor
 * (responder/proposer), filters candidate models BEFORE executing `'Canon Replay Pairwise Judge'`,
 * and derives `JudgeVendor` strictly from the ACTUAL executed `promptRun.VendorID` (Findings 1181 & 1193).
 */
export class ManagedPromptCanonReplayJudge implements ICanonReplayJudge {
    private readonly options: ManagedPromptCanonReplayJudgeOptions;

    public constructor(options: ManagedPromptCanonReplayJudgeOptions = {}) {
        this.options = options;
    }

    public async JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput> {
        AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayJudge');
        const mergedExcluded = Array.from(
            new Set(
                [...(this.options.ExcludedVendors ?? []), ...(input.ExcludedVendors ?? [])]
                    .map((v) => v.trim())
                    .filter((v) => v.length > 0),
            ),
        );
        if (mergedExcluded.length === 0) {
            throw new Error(
                'ManagedPromptCanonReplayJudge: at least one excluded vendor (responder/proposer) is required before selecting a judge model (Finding 1181).',
            );
        }

        const promptName = this.options.PromptName ?? CANON_REPLAY_JUDGE_PROMPT_NAME;
        const provider = input.Provider ?? input.ContextUser?.OwningProvider;
        const previewRunner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
        const { Prompt, Candidates } = await resolvePromptAndCandidateModels(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
            ExcludedVendors: mergedExcluded,
            PreviewRunner: previewRunner,
            Provider: provider,
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
            answerA: EscapeUntrustedReviewPromptText(input.AnswerA),
            answerB: EscapeUntrustedReviewPromptText(input.AnswerB),
            presentationOrder: input.Order,
        };

        const excludedNorm = new Set(mergedExcluded.map(normalizeVendor));
        const excludedModelSet = new UUIDSet(input.ExcludedModelIDs ?? []);
        const pinnedModelId = input.PinnedModelID?.trim() || null;
        const pinnedVendorNorm = input.PinnedVendorName ? normalizeVendor(input.PinnedVendorName) : null;
        const filteredCandidates = Candidates.filter((c) => {
            if (excludedModelSet.Has(c.ModelID)) return false;
            if (pinnedModelId && !UUIDsEqual(c.ModelID, pinnedModelId)) return false;
            return true;
        });
        const isSecondary = Boolean(provider && !IsEngineBoundToProvider(AIEngine.Instance, provider));
        const scopedCatalog = GetProviderScopedAIEngine(provider, input.ContextUser);
        let res: AIPromptRunResult<ParsedReplayJudgePayload> | null = null;
        let executed: { readonly ModelID: string; readonly VendorName: string } | null = null;
        let lastError = filteredCandidates.length === 0 ? 'no eligible non-excluded/pinned judge candidate available' : 'unknown error';
        let exclusionViolationError: string | null = null;
        let lastValidationErr: CanonGovernanceError | null = null;
        for (const candidate of filteredCandidates) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayJudge');
            let validated: ReturnType<typeof ResolveAndValidateProviderPromptOverride>;
            try {
                validated = ResolveAndValidateProviderPromptOverride({
                    Prompt, ModelID: candidate.ModelID, VendorID: candidate.VendorID ?? null,
                    Provider: provider, AIEngineCatalog: scopedCatalog, IsSecondaryProvider: isSecondary,
                });
            } catch (valErr: unknown) {
                if (valErr instanceof CanonGovernanceError) { lastValidationErr = valErr; lastError = valErr.message; continue; }
                throw valErr;
            }
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            if (provider) promptParams.provider = provider;
            promptParams.override = validated.VendorID
                ? { modelId: validated.ModelID ?? candidate.ModelID, vendorId: validated.VendorID }
                : { modelId: validated.ModelID ?? candidate.ModelID };
            promptParams.data = promptData;
            if (input.AbortSignal) promptParams.cancellationToken = input.AbortSignal;
            if (isSecondary && provider && Prompt.TemplateID) {
                const rendered = await RenderSecondaryProviderPromptTemplate({ Prompt, Provider: provider, ContextUser: input.ContextUser, Data: promptData, Autoescape: false });
                if (rendered !== undefined) promptParams.systemPromptOverride = rendered;
            }

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            let attempt: AIPromptRunResult<ParsedReplayJudgePayload>;
            try {
                attempt = await runner.ExecutePrompt<ParsedReplayJudgePayload>(promptParams);
            } catch (execErr: unknown) {
                rethrowReplayPromptExecutionError(execErr, 'ManagedPromptCanonReplayJudge', candidate.ModelID, input.AbortSignal);
            }
            // Opus R4-M5: Flush pending saves BEFORE reading cost on EVERY judge attempt.
            try {
                await flushRunnerSavesSafely(runner);
            } catch (flushErr: unknown) {
                const flushedCost = ExtractLearningPromptRunCostUSD(attempt.promptRun);
                const detail = flushErr instanceof Error ? flushErr.message : String(flushErr);
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonReplayJudge: FlushPendingSaves failed (${detail}).`,
                    {
                        PromptRun: attempt.promptRun,
                        PromptRunID: attempt.promptRun?.ID ?? null,
                        CostUSD: flushedCost,
                        HasUnknownCost: flushedCost === null,
                        ModelID: attempt.promptRun?.ModelID ?? candidate.ModelID,
                    },
                );
            }
            const attemptCostUSD = ExtractLearningPromptRunCostUSD(attempt.promptRun);
            // Astra R5-H11 / Opus R5-L2: Preserve accrued cost (and unknown-cost state) on post-dispatch cancellation!
            if (input.AbortSignal?.aborted) {
                throw new CanonGovernanceError(
                    'CANCELLED',
                    'ManagedPromptCanonReplayJudge: operation cancelled by AbortSignal after judge execution.',
                    'ManagedPromptCanonReplayJudge cancelled by AbortSignal.',
                    attemptCostUSD ?? undefined,
                    attemptCostUSD === null,
                );
            }
            if (attempt.success) {
                let attemptExecuted: { readonly ModelID: string; readonly VendorName: string };
                try {
                    attemptExecuted = resolveActualExecutedModelAndVendor(
                        attempt, 'ManagedPromptCanonReplayJudge', provider, input.ContextUser,
                        validated.AllowedVendorIDs, isSecondary ? validated.ModelID : null,
                    );
                } catch (metaErr: unknown) {
                    const detail = metaErr instanceof Error ? metaErr.message : String(metaErr);
                    throw new LearningPromptExecutionError(detail, { PromptRun: attempt.promptRun, PromptRunID: attempt.promptRun?.ID ?? null, CostUSD: attemptCostUSD, HasUnknownCost: attemptCostUSD === null, ModelID: attempt.promptRun?.ModelID ?? candidate.ModelID });
                }
                const violatesModelOrPin =
                    excludedModelSet.Has(attemptExecuted.ModelID) ||
                    (pinnedModelId != null && !UUIDsEqual(attemptExecuted.ModelID, pinnedModelId)) ||
                    (pinnedVendorNorm != null && normalizeVendor(attemptExecuted.VendorName) !== pinnedVendorNorm);
                if (excludedNorm.has(normalizeVendor(attemptExecuted.VendorName)) || violatesModelOrPin) {
                    exclusionViolationError = `ManagedPromptCanonReplayJudge: actual executed judge '${attemptExecuted.ModelID}'/'${attemptExecuted.VendorName}' violates cross-vendor exclusion / model separation or AB/BA judge pin (Finding 1181 / Opus R15-H8 / Astra R15-M15).`;
                    LogError(exclusionViolationError);
                    if (!isConfirmedZeroCostPreDispatchFailure(attempt)) {
                        throw new LearningPromptExecutionError(exclusionViolationError, { PromptRun: attempt.promptRun, PromptRunID: attempt.promptRun?.ID ?? null, CostUSD: attemptCostUSD, HasUnknownCost: attemptCostUSD === null, ModelID: attemptExecuted.ModelID });
                    }
                    continue;
                }
                res = attempt;
                executed = attemptExecuted;
                break;
            }
            lastError = attempt.errorMessage ?? 'unknown error';
            LogError(`ManagedPromptCanonReplayJudge: candidate ModelID '${candidate.ModelID}' failed (${lastError}).`);
            if (!isConfirmedZeroCostPreDispatchFailure(attempt)) {
                throw new LearningPromptExecutionError(`ManagedPromptCanonReplayJudge: judge execution failed (${lastError}).`, { PromptRun: attempt.promptRun, PromptRunID: attempt.promptRun?.ID ?? null, CostUSD: attemptCostUSD, HasUnknownCost: attemptCostUSD === null, ModelID: attempt.promptRun?.ModelID ?? candidate.ModelID });
            }
        }
        if (!res || !executed) {
            if (exclusionViolationError) throw new Error(exclusionViolationError);
            if (lastValidationErr) throw lastValidationErr;
            throw new Error(`ManagedPromptCanonReplayJudge: judge execution failed (${lastError}).`);
        }

        const judgeCostUSD = ExtractLearningPromptRunCostUSD(res.promptRun);
        const parsed: ParsedReplayJudgePayload | null =
            res.result && typeof res.result === 'object'
                ? res.result
                : CleanAndParseJSON<ParsedReplayJudgePayload>(res.rawResult ?? '');
        // Astra R5-H11: Guard non-string winner/rationale BEFORE calling .trim() so malformed judge
        // output throws a cost-preserving LearningPromptExecutionError, never an unpriced TypeError!
        const rawWinnerField: unknown = parsed?.winner ?? parsed?.Winner;
        const rawWinner = typeof rawWinnerField === 'string' ? rawWinnerField.trim() : '';
        let winner: CanonReplayJudgeChoice;
        if (rawWinner === 'A' || rawWinner === 'B' || rawWinner === 'Tie') {
            winner = rawWinner;
        } else {
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonReplayJudge: invalid winner '${typeof rawWinnerField === 'string' ? rawWinner : String(rawWinnerField ?? '')}' in judge response (expected 'A', 'B', or 'Tie').`,
                {
                    PromptRun: res.promptRun,
                    PromptRunID: res.promptRun?.ID ?? null,
                    CostUSD: judgeCostUSD,
                    HasUnknownCost: judgeCostUSD === null,
                    ModelID: executed.ModelID,
                },
            );
        }
        const rawRationaleField: unknown = parsed?.rationale ?? parsed?.Rationale;
        return {
            Winner: winner,
            Rationale: typeof rawRationaleField === 'string' ? rawRationaleField.trim() : '',
            JudgeModelID: executed.ModelID,
            JudgeVendor: executed.VendorName,
            PromptRunID: res.promptRun?.ID ?? null,
            CostUSD: judgeCostUSD,
        };
    }
}

/** Input for production orchestration {@link RunCanonProposalReplayVerification} (Findings 606, 1186, 1187 / A64). */
export interface RunCanonProposalReplayVerificationParams {
    readonly ProposalID: string;
    /** Optional expected graph ID; when supplied, MUST match the proposal's authoritative target graph (Finding 1186). */
    readonly GraphID?: string;
    readonly MaxTrials?: number;
    /** Optional USD budget cap enforced across counterfactual replay calls (Opus R3-M5 / Canon A2). */
    readonly MaxCostUSD?: number;
    readonly AgentRunIDs?: readonly string[];
    readonly IncludeOtherUsersRuns?: boolean;
    readonly Responder?: ICanonReplayResponder;
    readonly Judge?: ICanonReplayJudge;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    /** Optional cooperative cancellation signal checked before loading trials and running replay. */
    readonly AbortSignal?: AbortSignal;
}

/** Result returned by {@link RunCanonProposalReplayVerification}. */
export interface RunCanonProposalReplayVerificationResult {
    readonly Skipped: boolean;
    readonly SkipReason: string | null;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly LoaderSummary: LoadPastDecisionReplayTrialsResult;
    readonly VerificationResult: VerifyProposalByReplayResult | null;
    /** Total USD spend incurred during replay verification (0 when skipped). */
    readonly TotalCostUSD?: number;
    /** True when replay stopped or skipped because `MaxCostUSD` was exhausted or `<= 0`. */
    readonly StoppedAtCostCap?: boolean;
    /** True when replay stopped fail-closed due to unknown model cost (Canon A2). */
    readonly StoppedForUnknownCost?: boolean;
}

const ELIGIBLE_REPLAY_PROPOSAL_STATUSES = new Set<MJAIAgentLearningCycleProposalEntity['Status']>([
    'Draft',
    'Awaiting Approval',
]);

async function loadAndAuthorizeProposalForReplay(
    params: RunCanonProposalReplayVerificationParams,
): Promise<{
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly GraphID: string;
    readonly GraphName: string;
}> {
    const proposal = await params.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        params.ContextUser,
    );
    if (!(await proposal.InnerLoad(CompositeKey.FromID(params.ProposalID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        throw new CanonGovernanceError(
            'NOT_FOUND',
            `RunCanonProposalReplayVerification: proposal '${params.ProposalID}' not found.`,
        );
    }
    if (!ELIGIBLE_REPLAY_PROPOSAL_STATUSES.has(proposal.Status)) {
        throw new CanonGovernanceError(
            'INVALID_PROPOSAL_STATE',
            `RunCanonProposalReplayVerification: proposal '${proposal.ID}' has status '${proposal.Status}' and cannot be replayed (only Draft or Awaiting Approval proposals are eligible; Finding 1186).`,
        );
    }

    // Decision A64 / Finding 1194: proposer cannot stamp replay evidence on their own proposal
    // (covers both relational proposal.UserID and ProposedPayload.proposedByUserId via shared helper).
    if (IsUserProposerOfProposal(proposal, params.ContextUser.ID)) {
        throw new CanonGovernanceError(
            'PROPOSER_SELF_REPLAY',
            `RunCanonProposalReplayVerification: caller '${params.ContextUser.ID}' is the proposer of '${proposal.ID}' and cannot stamp replay verification evidence on their own proposal (Decision A64 / Finding 1194).`,
        );
    }

    const parsedPayload: ProposalJsonObject = proposal.ProposedPayload
        ? (CleanAndParseJSON<ProposalJsonObject>(proposal.ProposedPayload) ?? {})
        : {};
    const targetGraphs = await ResolveAuthoritativeProposalTargetGraphIDs(
        proposal,
        parsedPayload,
        params.ContextUser,
        params.Provider,
    );
    if (targetGraphs.GraphIDs.length !== 1) {
        throw new CanonGovernanceError(
            'OUT_OF_SCOPE',
            `RunCanonProposalReplayVerification: proposal '${proposal.ID}' must resolve to exactly one authoritative graph (resolved ${targetGraphs.GraphIDs.length}; Finding 1186).`,
        );
    }
    const derivedGraphId = targetGraphs.GraphIDs[0];
    if (params.GraphID && !UUIDsEqual(params.GraphID, derivedGraphId)) {
        throw new CanonGovernanceError(
            'OUT_OF_SCOPE',
            `RunCanonProposalReplayVerification: requested GraphID '${params.GraphID}' does not match proposal '${proposal.ID}' authoritative graph '${derivedGraphId}' (Finding 1186).`,
        );
    }

    // Decision A64: stamping replay evidence requires Approve permission on the proposal's graph (or Owner/System)
    const canApprove =
        IsOwnerOrSystemUser(params.ContextUser) ||
        (await GraphEngine.Instance.CanUserApproveGraph(params.ContextUser, derivedGraphId, params.Provider));
    if (!canApprove) {
        throw new CanonGovernanceError(
            'ACCESS_DENIED',
            `RunCanonProposalReplayVerification: caller lacks Approve permission on graph '${derivedGraphId}' to stamp replay verification evidence (Decision A64).`,
        );
    }

    // Findings 1186 & 1195: refuse proposals whose target concept(s) or edge(s) (relational OR payload) are retracted
    await AssertProposalTargetsNotRetracted(proposal, parsedPayload, params.ContextUser, params.Provider);

    // Finding 1186 & Astra M5: fail closed if the authoritative graph cannot be loaded, is inactive, or is non-Canon
    const graph = await params.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', params.ContextUser);
    if (!(await graph.InnerLoad(CompositeKey.FromID(derivedGraphId))) || graph.Status !== 'Active' || !graph.Name?.trim()) { // first-pk-ok: MJ: Graphs single PK ID
        throw new Error(
            `RunCanonProposalReplayVerification: authoritative graph '${derivedGraphId}' could not be loaded or is not Active (Finding 1186).`,
        );
    }
    // Finding 1186 & Astra R5-H5: require positive provider-scoped Canon graph classification (fail closed).
    await AssertGraphIsAuthoritativeCanonGraph(
        graph,
        params.Provider,
        params.ContextUser,
        'RunCanonProposalReplayVerification',
    );
    return { Proposal: proposal, GraphID: derivedGraphId, GraphName: graph.Name.trim() };
}

/**
 * Pre-validates that a proposal exists, is in an eligible replay status (`Draft` / `Awaiting Approval`),
 * is not self-proposed, resolves to a single authorized active graph, and has no retracted targets.
 * Used by callers that also reset another proposal so invalid replay inputs fail before any DB write.
 */
export async function ValidateProposalEligibleForReplay(
    params: Pick<RunCanonProposalReplayVerificationParams, 'ProposalID' | 'GraphID' | 'ContextUser' | 'Provider' | 'AbortSignal'>,
): Promise<{ readonly GraphID: string; readonly GraphName: string }> {
    AssertCanonOperationNotAborted(params.AbortSignal, 'ValidateProposalEligibleForReplay');
    const validated = await loadAndAuthorizeProposalForReplay(params);
    return { GraphID: validated.GraphID, GraphName: validated.GraphName };
}

/**
 * End-to-end production entry point wired by `Review Canon Proposals` (`RunCounterfactualReplay=true`)
 * to validate proposal/graph/approver governance (Finding 1186 / Decision A64), load persisted past
 * decisions for the proposal's authoritative graph, and verify via {@link VerifyProposalByReplay}.
 */
export async function RunCanonProposalReplayVerification(
    params: RunCanonProposalReplayVerificationParams,
): Promise<RunCanonProposalReplayVerificationResult> {
    AssertCanonOperationNotAborted(params.AbortSignal, 'RunCanonProposalReplayVerification');
    const { Proposal: proposal, GraphID: graphId, GraphName: graphName } =
        await loadAndAuthorizeProposalForReplay(params);
    AssertCanonOperationNotAborted(params.AbortSignal, 'RunCanonProposalReplayVerification');

    // Opus R3-M5: Skip replay cleanly at $0 when effective budget cap is <= 0.
    if (params.MaxCostUSD !== undefined && params.MaxCostUSD <= 0) {
        return {
            Skipped: true,
            SkipReason: 'Counterfactual replay skipped: effective MaxCostUSD is 0 ($0 cost cap).',
            GraphID: graphId,
            GraphName: graphName,
            LoaderSummary: {
                Trials: [],
                CapHit: false,
                CapReason: null,
                SettingsClamped: false,
                MaxTrialsApplied: 0,
                ScanLimitApplied: 0,
                MaxTurnsPerConversationApplied: 0,
                ScannedContextItemsCount: 0,
                SkippedMissingQuestionCount: 0,
                SkippedConversationTurnCapCount: 0,
                SkippedUnauthorizedOrOtherGraphCount: 0,
            },
            VerificationResult: null,
            TotalCostUSD: 0,
            StoppedAtCostCap: true,
            StoppedForUnknownCost: false,
        };
    }

    const loaderSummary = await LoadPastDecisionReplayTrials({
        GraphID: graphId,
        AgentRunIDs: params.AgentRunIDs,
        MaxTrials: params.MaxTrials,
        IncludeOtherUsersRuns: params.IncludeOtherUsersRuns,
        ContextUser: params.ContextUser,
        Provider: params.Provider,
    });
    if (loaderSummary.Trials.length === 0) {
        return {
            Skipped: true,
            SkipReason: 'No eligible past agent-run user questions found for counterfactual replay.',
            GraphID: graphId,
            GraphName: graphName,
            LoaderSummary: loaderSummary,
            VerificationResult: null,
            TotalCostUSD: 0,
            StoppedAtCostCap: false,
            StoppedForUnknownCost: false,
        };
    }

    const isSecondary = !IsEngineBoundToProvider(AIEngine.Instance, params.Provider);
    const aiEngine = isSecondary
        ? await EnsureProviderScopedAICatalog(params.Provider, params.ContextUser)
        : GetProviderScopedAIEngine(params.Provider, params.ContextUser);
    if (!aiEngine.Loaded) { await aiEngine.Config(false, params.ContextUser, params.Provider); }
    const proposingModelVendors = await ResolveExcludedProposingVendorsForReplay(proposal, params.ContextUser, params.Provider);

    const candidateText = [proposal.Title, proposal.Claim].filter((s) => Boolean(s && s.trim())).join(': ').trim();
    const responder =
        params.Responder ??
        new ManagedPromptCanonReplayResponder({
            GraphName: graphName,
            Provider: params.Provider,
        });
    const judge =
        params.Judge ??
        new ManagedPromptCanonReplayJudge({
            ExcludedVendors: proposingModelVendors,
        });

    const verificationResult = await VerifyProposalByReplay({
        Proposal: proposal,
        CandidateConceptText: candidateText,
        Trials: loaderSummary.Trials,
        Responder: responder,
        Judge: judge,
        ProposingModelVendor: proposingModelVendors.length === 1 ? proposingModelVendors[0] : null,
        ProposingModelVendors: proposingModelVendors,
        MaxTrials: loaderSummary.MaxTrialsApplied,
        MaxCostUSD: params.MaxCostUSD,
        AbortSignal: params.AbortSignal,
        ReloadAndVerifyBeforeSave: async (targetProposal) => {
            AssertCanonOperationNotAborted(params.AbortSignal, 'RunCanonProposalReplayVerification');
            // Findings 1199 & 1202 + Astra R13-M7: Reload & re-verify ALL material eligibility checks
            // (status, self-proposer, graph scope, Approve permission, non-retracted targets, active Canon graph)
            // inside the final locked transaction right before stamping verification evidence.
            const verified = await loadAndAuthorizeProposalForReplay({
                ...params,
                ProposalID: targetProposal.ID,
                GraphID: graphId,
            });
            return verified.Proposal;
        },
        ContextUser: params.ContextUser,
        Provider: params.Provider,
    });
    const totalCostUSD = verificationResult.TotalCostUSD ?? 0;
    const stoppedAtCostCap = verificationResult.StoppedAtCostCap === true;
    const stoppedForUnknownCost = verificationResult.StoppedForUnknownCost === true;
    const skipped = verificationResult.ReplayTrialsCount === 0;
    return {
        Skipped: skipped,
        SkipReason: !skipped
            ? null
            : stoppedForUnknownCost
              ? 'Counterfactual replay halted fail-closed due to unknown model cost (Canon A2).'
              : 'Counterfactual replay halted before completing a trial because MaxCostUSD was reached.',
        GraphID: graphId,
        GraphName: graphName,
        LoaderSummary: loaderSummary,
        VerificationResult: skipped ? null : verificationResult,
        TotalCostUSD: totalCostUSD,
        StoppedAtCostCap: stoppedAtCostCap,
        StoppedForUnknownCost: stoppedForUnknownCost,
    };
}
