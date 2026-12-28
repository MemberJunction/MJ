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
    IsCanonGraph,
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
import { CleanAndParseJSON, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CanonContextResolver } from './CanonContextResolver';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';
import { IsOwnerOrSystemUser } from './CanonGovernanceRequestHelpers';
import { EscapeUntrustedReviewPromptText } from './CanonProposalAIReviewer';
import {
    ExtractLearningPromptRunCostUSD,
    LearningPromptExecutionError,
} from '../learning/CanonLearningPromptUtils';
import {
    LoadPastDecisionReplayTrials,
    type LoadPastDecisionReplayTrialsResult,
} from './CanonReplayTrialLoader';
import {
    CANON_REPLAY_JUDGE_PROMPT_NAME,
    CANON_REPLAY_RESPONDER_PROMPT_NAME,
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

function resolveVendorById(vendorId: string | null | undefined): string {
    if (!vendorId) return '';
    for (const v of AIEngine.Instance.Vendors ?? []) {
        if (v.ID && v.Name && UUIDsEqual(v.ID, vendorId)) {
            return v.Name;
        }
    }
    return '';
}

function resolveVendorForCatalogModel(modelId: string | null | undefined, vendorId?: string | null): string {
    const direct = resolveVendorById(vendorId);
    if (direct) return direct;
    if (modelId) {
        const mv = (AIEngine.Instance.ModelVendors ?? []).find(
            (m) => UUIDsEqual(m.ModelID, modelId) && m.Status === 'Active',
        );
        if (mv?.Vendor) return mv.Vendor;
        if (mv?.VendorID) {
            const byMv = resolveVendorById(mv.VendorID);
            if (byMv) return byMv;
        }
    }
    return '';
}

function resolveActualExecutedModelAndVendor<T>(
    runResult: AIPromptRunResult<T>,
    contextLabel: string,
): { readonly ModelID: string; readonly VendorName: string } {
    const actualModelId =
        runResult.promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        '';
    // Finding 1193: require actual executed VendorID from promptRun (or vendorSelected); never
    // guess from the first active ModelVendors row when VendorID is missing.
    const actualVendorId =
        runResult.promptRun?.VendorID?.trim() ||
        runResult.modelSelectionInfo?.vendorSelected?.ID?.trim() ||
        '';
    if (!actualModelId) {
        throw new Error(
            `${contextLabel}: prompt run did not report an actual executed ModelID; refusing to trust planned model for cross-vendor separation (Finding 1181).`,
        );
    }
    if (!actualVendorId) {
        throw new Error(
            `${contextLabel}: prompt run did not report an actual executed VendorID for ModelID '${actualModelId}'; failing closed instead of guessing vendor (Finding 1193).`,
        );
    }
    const vendorName = resolveVendorById(actualVendorId);
    if (!vendorName) {
        throw new Error(
            `${contextLabel}: could not resolve AI Vendor name for actual executed VendorID '${actualVendorId}' (Finding 1181).`,
        );
    }
    return { ModelID: actualModelId, VendorName: vendorName };
}

function didAttemptConsumePaidCall<T>(attempt: AIPromptRunResult<T>): boolean {
    const pr = attempt.promptRun;
    if (!pr) return false;
    const tokens = Number(pr.TokensUsed ?? 0);
    const cost = Number(pr.TotalCost ?? 0);
    return (Number.isFinite(tokens) && tokens > 0) || (Number.isFinite(cost) && cost > 0);
}

function resolveVendorIdByName(vendorName: string | null | undefined): string | undefined {
    const normalized = normalizeVendor(vendorName);
    if (!normalized) return undefined;
    for (const v of AIEngine.Instance.Vendors ?? []) {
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
    runner?: AIPromptRunner,
): CandidateModelSelection[] {
    if (!runner || typeof runner.PreviewModelSelection !== 'function') {
        return [];
    }
    const previewItems = runner.PreviewModelSelection(prompt);
    const out: CandidateModelSelection[] = [];
    const seen = new Set<string>();
    for (const item of previewItems) {
        if (!item.HasCredentials || !item.VendorName) {
            continue;
        }
        if (excluded.has(normalizeVendor(item.VendorName))) {
            continue;
        }
        const vendorId = resolveVendorIdByName(item.VendorName);
        appendUniqueCandidate(out, seen, {
            ModelID: item.ModelID,
            VendorID: vendorId,
            VendorName: item.VendorName,
        });
    }
    return out;
}

async function resolvePromptAndCandidateModels(
    promptName: string,
    contextUser: UserInfo,
    options?: {
        readonly ModelID?: string;
        readonly ExcludedVendors?: readonly string[];
        readonly PreviewRunner?: AIPromptRunner;
    },
): Promise<{
    readonly Prompt: NonNullable<(typeof AIEngine.Instance.Prompts)[number]>;
    readonly Candidates: readonly CandidateModelSelection[];
}> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser);
    }
    const prompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
    );
    if (!prompt) {
        throw new Error(`CanonReplayVerifier: managed prompt '${promptName}' not found in AIEngine.`);
    }
    const excluded = new Set((options?.ExcludedVendors ?? []).map(normalizeVendor).filter((v) => v.length > 0));

    if (options?.ModelID) {
        const vendor = resolveVendorForCatalogModel(options.ModelID);
        if (!vendor) {
            throw new Error(`CanonReplayVerifier: could not resolve AI Vendor for ModelID '${options.ModelID}'.`);
        }
        if (excluded.has(normalizeVendor(vendor))) {
            throw new Error(`CanonReplayVerifier: ModelID '${options.ModelID}' belongs to excluded vendor '${vendor}'.`);
        }
        const matchingPm = (AIEngine.Instance.PromptModels ?? []).find(
            (pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && UUIDsEqual(pm.ModelID, options.ModelID!),
        );
        const vendorId = matchingPm?.VendorID ?? resolveVendorIdByName(vendor);
        return {
            Prompt: prompt,
            Candidates: [{ ModelID: options.ModelID, VendorID: vendorId ?? undefined, VendorName: vendor }],
        };
    }

    const candidates: CandidateModelSelection[] = [];
    const seen = new Set<string>();

    // Prefer candidates whose configured vendor is NOT excluded and already has credentials available,
    // so an unconfigured top-priority vendor (e.g. absent Anthropic key) does not trigger an
    // explicit-model failover onto an excluded aggregator vendor (e.g. OpenRouter).
    for (const previewCandidate of collectCredentialedPreviewCandidates(prompt, excluded, options?.PreviewRunner)) {
        appendUniqueCandidate(candidates, seen, previewCandidate);
    }

    const activePromptModels = (AIEngine.Instance.PromptModels ?? [])
        .filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && Boolean(pm.ModelID))
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

    const seenModelIds = new UUIDSet();
    for (const pm of activePromptModels) {
        const vendor = resolveVendorForCatalogModel(pm.ModelID, pm.VendorID);
        if (!vendor || excluded.has(normalizeVendor(vendor))) {
            continue;
        }
        if (!seenModelIds.Has(pm.ModelID)) {
            seenModelIds.Add(pm.ModelID);
            appendUniqueCandidate(candidates, seen, {
                ModelID: pm.ModelID,
                VendorID: pm.VendorID ?? resolveVendorIdByName(vendor),
                VendorName: vendor,
            });
        }
    }

    if (candidates.length > 0) {
        return { Prompt: prompt, Candidates: candidates };
    }

    throw new Error(
        `CanonReplayVerifier: no active model on prompt '${promptName}' satisfies cross-vendor separation (excluded: ${Array.from(excluded).join(', ') || 'none'}).`,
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
        const provider = this.options.Provider ?? input.ContextUser?.OwningProvider;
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
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            canonContext: EscapeUntrustedReviewPromptText(canonContext),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
        };

        let lastError = 'empty response';
        for (const candidate of Candidates) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayResponder');
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            promptParams.override = candidate.VendorID
                ? { modelId: candidate.ModelID, vendorId: candidate.VendorID }
                : { modelId: candidate.ModelID };
            promptParams.data = promptData;
            if (input.AbortSignal) {
                promptParams.cancellationToken = input.AbortSignal;
            }

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            let res: AIPromptRunResult<unknown>;
            try {
                res = await runner.ExecutePrompt(promptParams);
            } catch (execErr: unknown) {
                if (input.AbortSignal?.aborted || execErr instanceof CanonGovernanceError) {
                    throw execErr;
                }
                const detail = execErr instanceof Error ? execErr.message : String(execErr);
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonReplayResponder: prompt execution threw (${detail}).`,
                    { CostUSD: null, ModelID: candidate.ModelID },
                );
            }
            const callCostUSD = ExtractLearningPromptRunCostUSD(res.promptRun);
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayResponder');
            if (!res.success || !res.rawResult?.trim()) {
                lastError = res.errorMessage ?? 'empty response';
                LogError(
                    `ManagedPromptCanonReplayResponder: candidate ModelID '${candidate.ModelID}' failed (${lastError}).`,
                );
                if (didAttemptConsumePaidCall(res)) {
                    throw new LearningPromptExecutionError(
                        `ManagedPromptCanonReplayResponder: prompt execution failed (${lastError}).`,
                        {
                            PromptRun: res.promptRun,
                            PromptRunID: res.promptRun?.ID ?? null,
                            CostUSD: callCostUSD,
                            ModelID: res.promptRun?.ModelID ?? candidate.ModelID,
                        },
                    );
                }
                continue;
            }
            const executed = resolveActualExecutedModelAndVendor(res, 'ManagedPromptCanonReplayResponder');
            return {
                Answer: res.rawResult.trim(),
                ModelID: executed.ModelID,
                Vendor: executed.VendorName,
                PromptRunID: res.promptRun?.ID ?? null,
                CostUSD: callCostUSD,
            };
        }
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
        const previewRunner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
        const { Prompt, Candidates } = await resolvePromptAndCandidateModels(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
            ExcludedVendors: mergedExcluded,
            PreviewRunner: previewRunner,
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
            answerA: EscapeUntrustedReviewPromptText(input.AnswerA),
            answerB: EscapeUntrustedReviewPromptText(input.AnswerB),
            presentationOrder: input.Order,
        };

        const excludedNorm = new Set(mergedExcluded.map(normalizeVendor));
        let res: AIPromptRunResult<ParsedReplayJudgePayload> | null = null;
        let executed: { readonly ModelID: string; readonly VendorName: string } | null = null;
        let lastError = 'unknown error';
        let exclusionViolationError: string | null = null;
        for (const candidate of Candidates) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayJudge');
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            promptParams.override = candidate.VendorID
                ? { modelId: candidate.ModelID, vendorId: candidate.VendorID }
                : { modelId: candidate.ModelID };
            promptParams.data = promptData;
            if (input.AbortSignal) {
                promptParams.cancellationToken = input.AbortSignal;
            }

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            let attempt: AIPromptRunResult<ParsedReplayJudgePayload>;
            try {
                attempt = await runner.ExecutePrompt<ParsedReplayJudgePayload>(promptParams);
            } catch (execErr: unknown) {
                if (input.AbortSignal?.aborted || execErr instanceof CanonGovernanceError) {
                    throw execErr;
                }
                const detail = execErr instanceof Error ? execErr.message : String(execErr);
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonReplayJudge: judge execution threw (${detail}).`,
                    { CostUSD: null, ModelID: candidate.ModelID },
                );
            }
            const attemptCostUSD = ExtractLearningPromptRunCostUSD(attempt.promptRun);
            AssertCanonOperationNotAborted(input.AbortSignal, 'ManagedPromptCanonReplayJudge');
            if (attempt.success) {
                const attemptExecuted = resolveActualExecutedModelAndVendor(attempt, 'ManagedPromptCanonReplayJudge');
                if (excludedNorm.has(normalizeVendor(attemptExecuted.VendorName))) {
                    exclusionViolationError =
                        `ManagedPromptCanonReplayJudge: actual executed judge vendor '${attemptExecuted.VendorName}' (ModelID '${attemptExecuted.ModelID}') violates cross-vendor exclusion [${mergedExcluded.join(', ')}] (Finding 1181).`;
                    LogError(exclusionViolationError);
                    continue;
                }
                res = attempt;
                executed = attemptExecuted;
                break;
            }
            lastError = attempt.errorMessage ?? 'unknown error';
            LogError(`ManagedPromptCanonReplayJudge: candidate ModelID '${candidate.ModelID}' failed (${lastError}).`);
            if (didAttemptConsumePaidCall(attempt)) {
                throw new LearningPromptExecutionError(
                    `ManagedPromptCanonReplayJudge: judge execution failed (${lastError}).`,
                    {
                        PromptRun: attempt.promptRun,
                        PromptRunID: attempt.promptRun?.ID ?? null,
                        CostUSD: attemptCostUSD,
                        ModelID: attempt.promptRun?.ModelID ?? candidate.ModelID,
                    },
                );
            }
        }
        if (!res || !executed) {
            if (exclusionViolationError) {
                throw new Error(exclusionViolationError);
            }
            throw new Error(`ManagedPromptCanonReplayJudge: judge execution failed (${lastError}).`);
        }

        const judgeCostUSD = ExtractLearningPromptRunCostUSD(res.promptRun);
        const parsed: ParsedReplayJudgePayload | null =
            res.result && typeof res.result === 'object'
                ? res.result
                : CleanAndParseJSON<ParsedReplayJudgePayload>(res.rawResult ?? '');
        const rawWinner = (parsed?.winner ?? parsed?.Winner ?? '').trim();
        let winner: CanonReplayJudgeChoice;
        if (rawWinner === 'A' || rawWinner === 'B' || rawWinner === 'Tie') {
            winner = rawWinner;
        } else {
            throw new LearningPromptExecutionError(
                `ManagedPromptCanonReplayJudge: invalid winner '${rawWinner}' in judge response (expected 'A', 'B', or 'Tie').`,
                {
                    PromptRun: res.promptRun,
                    PromptRunID: res.promptRun?.ID ?? null,
                    CostUSD: judgeCostUSD,
                    ModelID: executed.ModelID,
                },
            );
        }
        return {
            Winner: winner,
            Rationale: (parsed?.rationale ?? parsed?.Rationale ?? '').trim(),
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
    let graphTypes = GraphEngine.Instance.GraphTypes ?? [];
    if (graphTypes.length === 0 && params.Provider.EntityByName?.('MJ: Graph Types')) {
        const gtRes = await RunView.FromMetadataProvider(params.Provider).RunView<{ ID: string; IsCanon?: boolean }>(
            {
                EntityName: 'MJ: Graph Types',
                Fields: ['ID', 'IsCanon'],
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            params.ContextUser,
        );
        if (!gtRes.Success) {
            throw new CanonGovernanceError(
                'OUT_OF_SCOPE',
                `RunCanonProposalReplayVerification: failed verifying Canon graph type for '${graph.Name.trim()}': ${gtRes.ErrorMessage ?? 'unknown error'} (Astra R3-M5).`,
            );
        }
        graphTypes = (gtRes.Results ?? []) as typeof graphTypes;
    }
    if (graphTypes.length > 0) {
        const canonTypeIds = new UUIDSet(graphTypes.filter((gt) => gt.IsCanon).map((gt) => gt.ID));
        if (!IsCanonGraph(graph, canonTypeIds)) {
            throw new CanonGovernanceError(
                'OUT_OF_SCOPE',
                `RunCanonProposalReplayVerification: authoritative graph '${graph.Name.trim()}' is not a Canon graph (Astra M5).`,
            );
        }
    } else if (params.Provider.EntityByName?.('MJ: Graph Types')) {
        throw new CanonGovernanceError(
            'OUT_OF_SCOPE',
            `RunCanonProposalReplayVerification: cannot verify Canon graph type for '${graph.Name.trim()}' because MJ: Graph Types metadata returned zero rows (Astra R3-M5).`,
        );
    }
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

    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, params.ContextUser);
    }
    const proposingModelVendor = proposal.ProposingModelID
        ? resolveVendorForCatalogModel(proposal.ProposingModelID) || null
        : null;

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
            ExcludedVendors: proposingModelVendor ? [proposingModelVendor] : [],
        });

    const verificationResult = await VerifyProposalByReplay({
        Proposal: proposal,
        CandidateConceptText: candidateText,
        Trials: loaderSummary.Trials,
        Responder: responder,
        Judge: judge,
        ProposingModelVendor: proposingModelVendor,
        MaxTrials: loaderSummary.MaxTrialsApplied,
        MaxCostUSD: params.MaxCostUSD,
        AbortSignal: params.AbortSignal,
        ReloadAndVerifyBeforeSave: async (targetProposal) => {
            AssertCanonOperationNotAborted(params.AbortSignal, 'RunCanonProposalReplayVerification');
            // Findings 1199 & 1202: reload fresh DB row right before stamping so concurrent status
            // changes are caught and concurrent AI reviewer fields are preserved (never clobbered).
            const latest = await params.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                params.ContextUser,
            );
            if (!(await latest.InnerLoad(CompositeKey.FromID(targetProposal.ID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                throw new Error(
                    `RunCanonProposalReplayVerification: proposal '${targetProposal.ID}' no longer exists before stamping (Finding 1199).`,
                );
            }
            if (!ELIGIBLE_REPLAY_PROPOSAL_STATUSES.has(latest.Status)) {
                throw new Error(
                    `RunCanonProposalReplayVerification: proposal '${targetProposal.ID}' transitioned to status '${latest.Status}' during replay and cannot be stamped (Finding 1199).`,
                );
            }
            return latest;
        },
        ContextUser: params.ContextUser,
    });
    const totalCostUSD = verificationResult.TotalCostUSD ?? 0;
    const stoppedAtCostCap = verificationResult.StoppedAtCostCap === true;
    const stoppedForUnknownCost = verificationResult.StoppedForUnknownCost === true;
    if (verificationResult.ReplayTrialsCount === 0) {
        return {
            Skipped: true,
            SkipReason: stoppedForUnknownCost
                ? 'Counterfactual replay halted fail-closed due to unknown model cost (Canon A2).'
                : 'Counterfactual replay halted before completing a trial because MaxCostUSD was reached.',
            GraphID: graphId,
            GraphName: graphName,
            LoaderSummary: loaderSummary,
            VerificationResult: null,
            TotalCostUSD: totalCostUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            StoppedForUnknownCost: stoppedForUnknownCost,
        };
    }
    return {
        Skipped: false,
        SkipReason: null,
        GraphID: graphId,
        GraphName: graphName,
        LoaderSummary: loaderSummary,
        VerificationResult: verificationResult,
        TotalCostUSD: totalCostUSD,
        StoppedAtCostCap: stoppedAtCostCap,
        StoppedForUnknownCost: stoppedForUnknownCost,
    };
}
