/**
 * @fileoverview Counterfactual Verification by Replay with AB/BA order-swapped cross-vendor
 * judging (Wave 5 Slice 5.5 / D34).
 *
 * Verifies a candidate Canon proposal against historical trial questions by:
 * 1. Producing paired answers WITH and WITHOUT the candidate concept via {@link ICanonReplayResponder}.
 * 2. Evaluating every trial TWICE via {@link ICanonReplayJudge}:
 *    - `AB` order: `A = withConcept`, `B = withoutConcept`
 *    - `BA` order: `A = withoutConcept`, `B = withConcept`
 * 3. Enforcing **cross-vendor judge separation**: `JudgeVendor` MUST differ from `ResponderVendor`
 *    (and `ProposingModelVendor` when supplied), failing closed if any vendor matches.
 * 4. Rejecting position bias: only an order-consistent `withConcept` victory (`AB='A' && BA='B'`)
 *    counts as a `win`; only (`AB='B' && BA='A'`) counts as a `loss`; any tie or position-flip
 *    disagreement is recorded as `tie` so position-biased judges never inflate wins.
 * 5. Persisting `VerificationMethod = 'Counterfactual Replay'`, `ReplayTrialsCount`,
 *    `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`, and structured
 *    `VerificationEvidence` JSON onto `MJ: AI Agent Learning Cycle Proposals`.
 *
 * @module @memberjunction/ai-agents
 */

import {
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CanonContextResolver } from './CanonContextResolver';
import { EscapeUntrustedReviewPromptText } from './CanonProposalAIReviewer';

/** Managed prompt name used by {@link ManagedPromptCanonReplayResponder} (D34 / Finding 606). */
export const CANON_REPLAY_RESPONDER_PROMPT_NAME = 'Canon Replay Responder';
/** Managed prompt name used by {@link ManagedPromptCanonReplayJudge} (D34 / Finding 606). */
export const CANON_REPLAY_JUDGE_PROMPT_NAME = 'Canon Replay Pairwise Judge';

/** Entity-derived verification method union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalVerificationMethod = MJAIAgentLearningCycleProposalEntity['VerificationMethod'];

/** Verification method literal stamped by {@link VerifyProposalByReplay}. */
export const COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD: Extract<
    CanonProposalVerificationMethod,
    'Counterfactual Replay'
> = 'Counterfactual Replay';

/** Default cap on replay trials executed per proposal verification run. */
export const DEFAULT_MAX_REPLAY_TRIALS = 50; // Caps counterfactual replay LLM cost per proposal verification
/** Minimum required trials for counterfactual replay verification. */
export const MIN_REPLAY_TRIALS = 1; // At least one paired trial is required to compute ReplayWinDelta

/** Presentation order for a single pairwise judge invocation. */
export type CanonReplayPresentationOrder = 'AB' | 'BA';

/** Pairwise judge winner label for one presentation order. */
export type CanonReplayJudgeChoice = 'A' | 'B' | 'Tie';

/** Reconciled outcome across both AB and BA presentations for one trial. */
export type CanonReplayTrialOutcome = 'win' | 'loss' | 'tie';

/** One historical question replayed with and without the candidate Canon concept. */
export interface CanonReplayTrialQuestion {
    readonly TrialID: string;
    readonly Question: string;
    readonly ReferenceContext?: string;
    readonly SourceAgentRunID?: string | null;
}

/** Input passed to {@link ICanonReplayResponder.ProduceAnswer}. */
export interface CanonReplayResponderInput {
    readonly Trial: CanonReplayTrialQuestion;
    /** Candidate concept text when `IncludeCandidate === true`; `null` for the control answer. */
    readonly CandidateConceptText: string | null;
    readonly IncludeCandidate: boolean;
    readonly ContextUser: UserInfo;
}

/** Output returned by {@link ICanonReplayResponder.ProduceAnswer}. */
export interface CanonReplayResponderOutput {
    readonly Answer: string;
    readonly ModelID: string;
    readonly Vendor: string;
    readonly PromptRunID?: string | null;
}

/** Injectable responder producing counterfactual paired answers WITH and WITHOUT a candidate concept. */
export interface ICanonReplayResponder {
    ProduceAnswer(input: CanonReplayResponderInput): Promise<CanonReplayResponderOutput>;
}

/** Input passed to {@link ICanonReplayJudge.JudgePair}. */
export interface CanonReplayJudgeInput {
    readonly Trial: CanonReplayTrialQuestion;
    readonly AnswerA: string;
    readonly AnswerB: string;
    readonly Order: CanonReplayPresentationOrder;
    readonly ContextUser: UserInfo;
}

/** Output returned by {@link ICanonReplayJudge.JudgePair}. */
export interface CanonReplayJudgeOutput {
    readonly Winner: CanonReplayJudgeChoice;
    readonly Rationale: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly PromptRunID?: string | null;
}

/** Injectable cross-vendor judge comparing two candidate answers in a given presentation order. */
export interface ICanonReplayJudge {
    JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput>;
}

/** Structured per-trial audit record persisted inside `VerificationEvidence` JSON. */
export interface CanonReplayTrialEvidence {
    readonly TrialID: string;
    readonly Question: string;
    readonly SourceAgentRunID: string | null;
    readonly ResponderModelID: string;
    readonly ResponderVendor: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly ABVerdict: CanonReplayJudgeChoice;
    readonly ABRationale: string;
    readonly BAVerdict: CanonReplayJudgeChoice;
    readonly BARationale: string;
    readonly Outcome: CanonReplayTrialOutcome;
    readonly PositionBiasDetected: boolean;
    readonly WithConceptPromptRunID: string | null;
    readonly WithoutConceptPromptRunID: string | null;
    readonly ABJudgePromptRunID: string | null;
    readonly BAJudgePromptRunID: string | null;
}

/** Complete structured JSON persisted to `MJAIAgentLearningCycleProposalEntity.VerificationEvidence`. */
export interface CanonReplayVerificationEvidence {
    readonly Version: 1;
    readonly Method: typeof COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD;
    readonly ProposalID: string;
    readonly ProposingModelVendor: string | null;
    readonly TrialsCount: number;
    readonly WinsCount: number;
    readonly LossesCount: number;
    readonly TiesCount: number;
    readonly PositionBiasCount: number;
    readonly WinDelta: number;
    readonly ExecutedAt: string;
    readonly Trials: readonly CanonReplayTrialEvidence[];
}

/** Input parameters for {@link VerifyProposalByReplay}. */
export interface VerifyProposalByReplayParams {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly CandidateConceptText: string;
    readonly Trials: readonly CanonReplayTrialQuestion[];
    readonly Responder: ICanonReplayResponder;
    readonly Judge: ICanonReplayJudge;
    /** Optional vendor of the model that generated the proposal; judge vendor must also differ from this. */
    readonly ProposingModelVendor?: string | null;
    /** Optional trial cap (default `50`). */
    readonly MaxTrials?: number;
    /** Optional execution timestamp override (default `new Date()`). */
    readonly ExecutedAt?: Date;
    /** When `false`, updates proposal properties without calling `Proposal.Save()` (default `true`). */
    readonly SaveProposal?: boolean;
    readonly ContextUser: UserInfo;
}

/** Result returned by {@link VerifyProposalByReplay}. */
export interface VerifyProposalByReplayResult {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly ReplayTrialsCount: number;
    readonly ReplayWinsCount: number;
    readonly ReplayLossesCount: number;
    readonly ReplayTiesCount: number;
    readonly ReplayWinDelta: number;
    readonly Evidence: CanonReplayVerificationEvidence;
}

function normalizeVendor(vendor: string | null | undefined): string {
    return (vendor ?? '').trim().toLowerCase();
}

/**
 * Enforces D34 cross-vendor judge separation, failing closed whenever:
 * - `judgeVendor` or `responderVendor` is empty
 * - `judgeVendor` matches `responderVendor` (case-insensitive)
 * - `proposingModelVendor` is provided and `judgeVendor` matches it (case-insensitive)
 */
export function AssertCrossVendorJudgeSeparation(
    judgeVendor: string,
    responderVendor: string,
    proposingModelVendor?: string | null,
): void {
    const normJudge = normalizeVendor(judgeVendor);
    if (normJudge.length === 0) {
        throw new Error(
            'CanonReplayVerifier: JudgeVendor is required and cannot be empty (cross-vendor judge separation, D34).',
        );
    }
    const normResponder = normalizeVendor(responderVendor);
    if (normResponder.length === 0) {
        throw new Error(
            'CanonReplayVerifier: ResponderVendor is required and cannot be empty (cross-vendor judge separation, D34).',
        );
    }
    if (normJudge === normResponder) {
        throw new Error(
            `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ResponderVendor ('${responderVendor}') (D34).`,
        );
    }
    const normProposer = normalizeVendor(proposingModelVendor);
    if (normProposer.length > 0 && normJudge === normProposer) {
        throw new Error(
            `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ProposingModelVendor ('${proposingModelVendor}') (D34).`,
        );
    }
}

/**
 * Reconciles paired `AB` (`A = withConcept, B = withoutConcept`) and `BA`
 * (`A = withoutConcept, B = withConcept`) judge verdicts:
 * - `AB === 'A' && BA === 'B'` => `'win'` (order-consistent withConcept win)
 * - `AB === 'B' && BA === 'A'` => `'loss'` (order-consistent withoutConcept win)
 * - Anything else => `'tie'` (flags `PositionBiasDetected: true` when both orders pick the same slot)
 */
export function ReconcilePairedJudgeVerdicts(
    abVerdict: CanonReplayJudgeChoice,
    baVerdict: CanonReplayJudgeChoice,
): { readonly Outcome: CanonReplayTrialOutcome; readonly PositionBiasDetected: boolean } {
    if (abVerdict === 'A' && baVerdict === 'B') {
        return { Outcome: 'win', PositionBiasDetected: false };
    }
    if (abVerdict === 'B' && baVerdict === 'A') {
        return { Outcome: 'loss', PositionBiasDetected: false };
    }
    const positionBiasDetected =
        (abVerdict === 'A' && baVerdict === 'A') || (abVerdict === 'B' && baVerdict === 'B');
    return { Outcome: 'tie', PositionBiasDetected: positionBiasDetected };
}

function roundDecimal64(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.round(value * 10_000) / 10_000;
}

/**
 * Executes counterfactual replay verification for a candidate proposal across historical trials,
 * enforcing AB/BA presentation swapping and cross-vendor judge separation, and persists results
 * onto `MJAIAgentLearningCycleProposalEntity`.
 */
export async function VerifyProposalByReplay(
    params: VerifyProposalByReplayParams,
): Promise<VerifyProposalByReplayResult> {
    if (!params.Trials || params.Trials.length < MIN_REPLAY_TRIALS) {
        throw new Error('CanonReplayVerifier: at least one replay trial question is required.');
    }
    const candidateText = (params.CandidateConceptText ?? '').trim();
    if (candidateText.length === 0) {
        throw new Error('CanonReplayVerifier: CandidateConceptText cannot be empty.');
    }

    const maxTrials = Math.max(
        MIN_REPLAY_TRIALS,
        Math.floor(params.MaxTrials ?? DEFAULT_MAX_REPLAY_TRIALS),
    );
    const trialsToRun = params.Trials.slice(0, maxTrials);

    const trialEvidences: CanonReplayTrialEvidence[] = [];
    let winsCount = 0;
    let lossesCount = 0;
    let tiesCount = 0;
    let positionBiasCount = 0;

    for (const trial of trialsToRun) {
        const [withAns, withoutAns] = await Promise.all([
            params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: candidateText,
                IncludeCandidate: true,
                ContextUser: params.ContextUser,
            }),
            params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: null,
                IncludeCandidate: false,
                ContextUser: params.ContextUser,
            }),
        ]);

        const abJudge = await params.Judge.JudgePair({
            Trial: trial,
            AnswerA: withAns.Answer,
            AnswerB: withoutAns.Answer,
            Order: 'AB',
            ContextUser: params.ContextUser,
        });
        AssertCrossVendorJudgeSeparation(abJudge.JudgeVendor, withAns.Vendor, params.ProposingModelVendor);
        AssertCrossVendorJudgeSeparation(abJudge.JudgeVendor, withoutAns.Vendor, params.ProposingModelVendor);

        const baJudge = await params.Judge.JudgePair({
            Trial: trial,
            AnswerA: withoutAns.Answer,
            AnswerB: withAns.Answer,
            Order: 'BA',
            ContextUser: params.ContextUser,
        });
        AssertCrossVendorJudgeSeparation(baJudge.JudgeVendor, withAns.Vendor, params.ProposingModelVendor);
        AssertCrossVendorJudgeSeparation(baJudge.JudgeVendor, withoutAns.Vendor, params.ProposingModelVendor);

        const reconciled = ReconcilePairedJudgeVerdicts(abJudge.Winner, baJudge.Winner);
        if (reconciled.Outcome === 'win') {
            winsCount++;
        } else if (reconciled.Outcome === 'loss') {
            lossesCount++;
        } else {
            tiesCount++;
        }
        if (reconciled.PositionBiasDetected) {
            positionBiasCount++;
        }

        trialEvidences.push({
            TrialID: trial.TrialID,
            Question: trial.Question,
            SourceAgentRunID: trial.SourceAgentRunID ?? null,
            ResponderModelID: withAns.ModelID,
            ResponderVendor: withAns.Vendor,
            JudgeModelID: abJudge.JudgeModelID,
            JudgeVendor: abJudge.JudgeVendor,
            ABVerdict: abJudge.Winner,
            ABRationale: (abJudge.Rationale ?? '').trim(),
            BAVerdict: baJudge.Winner,
            BARationale: (baJudge.Rationale ?? '').trim(),
            Outcome: reconciled.Outcome,
            PositionBiasDetected: reconciled.PositionBiasDetected,
            WithConceptPromptRunID: withAns.PromptRunID ?? null,
            WithoutConceptPromptRunID: withoutAns.PromptRunID ?? null,
            ABJudgePromptRunID: abJudge.PromptRunID ?? null,
            BAJudgePromptRunID: baJudge.PromptRunID ?? null,
        });
    }

    const trialsCount = trialEvidences.length;
    const winDelta = roundDecimal64((winsCount - lossesCount) / trialsCount);
    const executedAt = params.ExecutedAt ?? new Date();

    const evidence: CanonReplayVerificationEvidence = {
        Version: 1,
        Method: COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD,
        ProposalID: params.Proposal.ID,
        ProposingModelVendor: params.ProposingModelVendor?.trim() || null,
        TrialsCount: trialsCount,
        WinsCount: winsCount,
        LossesCount: lossesCount,
        TiesCount: tiesCount,
        PositionBiasCount: positionBiasCount,
        WinDelta: winDelta,
        ExecutedAt: executedAt.toISOString(),
        Trials: trialEvidences,
    };

    const proposal = params.Proposal;
    proposal.VerificationMethod = COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD;
    proposal.ReplayTrialsCount = trialsCount;
    proposal.ReplayWinsCount = winsCount;
    proposal.ReplayLossesCount = lossesCount;
    proposal.ReplayWinDelta = winDelta;
    proposal.VerificationEvidence = JSON.stringify(evidence);

    if (params.SaveProposal !== false) {
        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: proposal.ContextCurrentUser?.ID ?? params.ContextUser.ID,
                targetRecordId: proposal.ID,
            },
            () => proposal.Save(),
        );
        if (!saved) {
            throw new Error(
                `CanonReplayVerifier: failed saving replay verification results for proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    return {
        Proposal: proposal,
        ReplayTrialsCount: trialsCount,
        ReplayWinsCount: winsCount,
        ReplayLossesCount: lossesCount,
        ReplayTiesCount: tiesCount,
        ReplayWinDelta: winDelta,
        Evidence: evidence,
    };
}

/** Parameters for {@link LoadPastDecisionReplayTrials} (D34 / Finding 606). */
export interface LoadPastDecisionReplayTrialsParams {
    /** Graph whose past agent-run decisions should be loaded from `MJ: AI Agent Context Items` + `MJ: AI Agent Runs`. */
    readonly GraphID: string;
    /** Optional explicit subset of persisted `MJ: AI Agent Runs.ID` values to load. */
    readonly AgentRunIDs?: readonly string[];
    /** Maximum past-decision trials to return (default `10`). */
    readonly MaxTrials?: number;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}

interface PastContextItemRow {
    readonly AgentRunID?: string | null;
    readonly GraphConceptID?: string | null;
    readonly Details?: string | null;
}

interface PastAgentRunRow {
    readonly ID: string;
    readonly Data?: string | null;
    readonly Message?: string | null;
}

function extractQuestionFromAgentRun(run: PastAgentRunRow): { readonly Question: string; readonly ReferenceContext?: string } | null {
    let referenceContext: string | undefined;
    if (run.Data && run.Data.trim().length > 0) {
        const parsed = CleanAndParseJSON<Record<string, unknown>>(run.Data);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if (typeof parsed['ReferenceContext'] === 'string' && parsed['ReferenceContext'].trim()) {
                referenceContext = parsed['ReferenceContext'].trim();
            }
            for (const key of ['Question', 'question', 'Prompt', 'prompt', 'UserMessage', 'userMessage', 'Input', 'input']) {
                const candidate = parsed[key];
                if (typeof candidate === 'string' && candidate.trim().length > 0) {
                    return { Question: candidate.trim(), ReferenceContext: referenceContext };
                }
            }
        }
    }
    const msg = (run.Message ?? '').trim();
    if (msg.length > 0) {
        return { Question: msg, ReferenceContext: referenceContext };
    }
    return null;
}

/**
 * Loads persisted past agent-run decisions from `MJ: AI Agent Context Items` and `MJ: AI Agent Runs`
 * scoped to `GraphID` so counterfactual replay runs against genuine historical runs rather than
 * synthetic inline strings (D34 / Finding 606).
 */
export async function LoadPastDecisionReplayTrials(
    params: LoadPastDecisionReplayTrialsParams,
): Promise<CanonReplayTrialQuestion[]> {
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        throw new Error('LoadPastDecisionReplayTrials: a metadata provider is required.');
    }
    const maxTrials = Math.max(1, Math.min(DEFAULT_MAX_REPLAY_TRIALS, Math.floor(params.MaxTrials ?? 10)));
    const rv = RunView.FromMetadataProvider(provider);

    let runIds: string[] = [];
    if (params.AgentRunIDs && params.AgentRunIDs.length > 0) {
        runIds = params.AgentRunIDs.map((id) => id.trim()).filter((id) => id.length > 0);
    } else {
        const ctxRes = await rv.RunView<PastContextItemRow>(
            {
                EntityName: 'MJ: AI Agent Context Items',
                Fields: ['AgentRunID', 'GraphConceptID', 'Details'],
                ExtraFilter: `[AgentRunID] IS NOT NULL`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: maxTrials * 10,
                ResultType: 'simple',
            },
            params.ContextUser,
        );
        if (!ctxRes.Success) {
            throw new Error(`LoadPastDecisionReplayTrials: failed querying context items: ${ctxRes.ErrorMessage ?? 'unknown error'}`);
        }
        const seenRuns = new UUIDSet();
        for (const row of ctxRes.Results ?? []) {
            if (!row.AgentRunID || seenRuns.Has(row.AgentRunID)) continue;
            const parsedDetails = row.Details ? CleanAndParseJSON<Record<string, unknown>>(row.Details) : null;
            const detailGraphId = typeof parsedDetails?.['GraphID'] === 'string' ? parsedDetails['GraphID'] : null;
            if (detailGraphId && UUIDsEqual(detailGraphId, params.GraphID)) {
                seenRuns.Add(row.AgentRunID);
                runIds.push(row.AgentRunID);
                if (runIds.length >= maxTrials * 2) break;
            }
        }
    }

    if (runIds.length === 0) {
        return [];
    }

    const inList = runIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const runsRes = await rv.RunView<PastAgentRunRow>(
        {
            EntityName: 'MJ: AI Agent Runs',
            Fields: ['ID', 'Data', 'Message'],
            ExtraFilter: `[ID] IN (${inList})`,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: runIds.length,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    if (!runsRes.Success) {
        throw new Error(`LoadPastDecisionReplayTrials: failed querying past agent runs: ${runsRes.ErrorMessage ?? 'unknown error'}`);
    }

    const trials: CanonReplayTrialQuestion[] = [];
    for (const run of runsRes.Results ?? []) {
        const extracted = extractQuestionFromAgentRun(run);
        if (!extracted) continue;
        trials.push({
            TrialID: `past-run-${run.ID}`,
            Question: extracted.Question,
            ...(extracted.ReferenceContext ? { ReferenceContext: extracted.ReferenceContext } : {}),
            SourceAgentRunID: run.ID,
        });
        if (trials.length >= maxTrials) break;
    }
    return trials;
}

/** Options for {@link ManagedPromptCanonReplayResponder} (D34 / Finding 606). */
export interface ManagedPromptCanonReplayResponderOptions {
    readonly GraphName?: string;
    readonly GraphNames?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
    readonly Resolver?: CanonContextResolver;
    readonly Provider?: IMetadataProvider;
}

async function resolvePromptAndModel(
    promptName: string,
    contextUser: UserInfo,
    options?: { readonly ModelID?: string; readonly ExcludedVendors?: readonly string[] },
): Promise<{
    readonly Prompt: NonNullable<(typeof AIEngine.Instance.Prompts)[number]>;
    readonly ModelID: string;
    readonly VendorName: string;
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
    const vendorNameById = new Map<string, string>();
    for (const v of AIEngine.Instance.Vendors ?? []) {
        if (v.ID && v.Name) vendorNameById.set(v.ID.toLowerCase(), v.Name);
    }
    const resolveVendorForModel = (modelId: string, promptModelVendorId?: string | null): string => {
        if (promptModelVendorId) {
            const direct = vendorNameById.get(promptModelVendorId.toLowerCase());
            if (direct) return direct;
        }
        const mv = (AIEngine.Instance.ModelVendors ?? []).find(
            (m) => UUIDsEqual(m.ModelID, modelId) && m.Status === 'Active',
        );
        return mv?.Vendor ?? (mv?.VendorID ? vendorNameById.get(mv.VendorID.toLowerCase()) ?? '' : '');
    };

    if (options?.ModelID) {
        const vendor = resolveVendorForModel(options.ModelID);
        if (!vendor) {
            throw new Error(`CanonReplayVerifier: could not resolve AI Vendor for ModelID '${options.ModelID}'.`);
        }
        if (excluded.has(normalizeVendor(vendor))) {
            throw new Error(`CanonReplayVerifier: ModelID '${options.ModelID}' belongs to excluded vendor '${vendor}'.`);
        }
        return { Prompt: prompt, ModelID: options.ModelID, VendorName: vendor };
    }

    const activePromptModels = (AIEngine.Instance.PromptModels ?? [])
        .filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && Boolean(pm.ModelID))
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

    for (const pm of activePromptModels) {
        const vendor = resolveVendorForModel(pm.ModelID, pm.VendorID);
        if (!vendor || excluded.has(normalizeVendor(vendor))) {
            continue;
        }
        return { Prompt: prompt, ModelID: pm.ModelID, VendorName: vendor };
    }

    throw new Error(
        `CanonReplayVerifier: no active model on prompt '${promptName}' satisfies cross-vendor separation (excluded: ${Array.from(excluded).join(', ') || 'none'}).`,
    );
}

/**
 * Production {@link ICanonReplayResponder} executing real {@link CanonContextResolver.Resolve}
 * (with `IncludeProposed` matching `IncludeCandidate`) followed by the managed `'Canon Replay Responder'`
 * LLM prompt via `AIPromptRunner` (D34 / Finding 606).
 */
export class ManagedPromptCanonReplayResponder implements ICanonReplayResponder {
    private readonly options: ManagedPromptCanonReplayResponderOptions;

    public constructor(options: ManagedPromptCanonReplayResponderOptions = {}) {
        this.options = options;
    }

    public async ProduceAnswer(input: CanonReplayResponderInput): Promise<CanonReplayResponderOutput> {
        const resolver = this.options.Resolver ?? new CanonContextResolver();
        const provider = this.options.Provider ?? input.ContextUser?.OwningProvider;
        const resolved = await resolver.Resolve({
            Question: input.Trial.Question,
            GraphName: this.options.GraphName,
            GraphNames: this.options.GraphNames,
            IncludeProposed: input.IncludeCandidate,
            EmitGapAlerts: false,
            ContextUser: input.ContextUser,
            Provider: provider,
        });

        let canonContext = resolved.PromptText.trim();
        if (input.IncludeCandidate && input.CandidateConceptText) {
            const candidateSnippet = input.CandidateConceptText.trim();
            if (candidateSnippet && !canonContext.includes(candidateSnippet)) {
                canonContext = canonContext
                    ? `${canonContext}\n\n### Candidate Canon Concept\n${candidateSnippet}`
                    : `### Candidate Canon Concept\n${candidateSnippet}`;
            }
        }

        const promptName = this.options.PromptName ?? CANON_REPLAY_RESPONDER_PROMPT_NAME;
        const { Prompt, ModelID, VendorName } = await resolvePromptAndModel(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
        });
        const promptParams = new AIPromptParams();
        promptParams.prompt = Prompt;
        promptParams.contextUser = input.ContextUser;
        promptParams.override = { modelId: ModelID };
        promptParams.data = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            canonContext: EscapeUntrustedReviewPromptText(canonContext),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
        };

        const runner = new AIPromptRunner();
        const res = await runner.ExecutePrompt(promptParams);
        if (!res.success || !res.rawResult?.trim()) {
            throw new Error(
                `ManagedPromptCanonReplayResponder: prompt execution failed (${res.errorMessage ?? 'empty response'}).`,
            );
        }
        return {
            Answer: res.rawResult.trim(),
            ModelID: res.modelSelectionInfo?.modelSelected?.ID ?? ModelID,
            Vendor: VendorName,
            PromptRunID: res.promptRun?.ID ?? null,
        };
    }
}

/** Options for {@link ManagedPromptCanonReplayJudge} (D34 / Finding 606). */
export interface ManagedPromptCanonReplayJudgeOptions {
    /** Vendors that MUST NOT be selected as the judge (e.g., `[responderVendor, proposingModelVendor]`). */
    readonly ExcludedVendors?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
}

interface ParsedReplayJudgePayload {
    readonly winner?: string;
    readonly Winner?: string;
    readonly rationale?: string;
    readonly Rationale?: string;
}

/**
 * Production cross-vendor {@link ICanonReplayJudge} executing the managed `'Canon Replay Pairwise Judge'`
 * prompt via `AIPromptRunner` on a vendor strictly distinct from `ExcludedVendors` (D34 / Finding 606).
 */
export class ManagedPromptCanonReplayJudge implements ICanonReplayJudge {
    private readonly options: ManagedPromptCanonReplayJudgeOptions;

    public constructor(options: ManagedPromptCanonReplayJudgeOptions = {}) {
        this.options = options;
    }

    public async JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput> {
        const promptName = this.options.PromptName ?? CANON_REPLAY_JUDGE_PROMPT_NAME;
        const { Prompt, ModelID, VendorName } = await resolvePromptAndModel(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
            ExcludedVendors: this.options.ExcludedVendors,
        });
        const promptParams = new AIPromptParams();
        promptParams.prompt = Prompt;
        promptParams.contextUser = input.ContextUser;
        promptParams.override = { modelId: ModelID };
        promptParams.data = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
            answerA: EscapeUntrustedReviewPromptText(input.AnswerA),
            answerB: EscapeUntrustedReviewPromptText(input.AnswerB),
            presentationOrder: input.Order,
        };

        const runner = new AIPromptRunner();
        const res = await runner.ExecutePrompt<ParsedReplayJudgePayload>(promptParams);
        if (!res.success) {
            throw new Error(
                `ManagedPromptCanonReplayJudge: judge execution failed (${res.errorMessage ?? 'unknown error'}).`,
            );
        }
        const parsed: ParsedReplayJudgePayload | null =
            res.result && typeof res.result === 'object'
                ? res.result
                : CleanAndParseJSON<ParsedReplayJudgePayload>(res.rawResult ?? '');
        const rawWinner = (parsed?.winner ?? parsed?.Winner ?? '').trim();
        let winner: CanonReplayJudgeChoice;
        if (rawWinner === 'A' || rawWinner === 'B' || rawWinner === 'Tie') {
            winner = rawWinner;
        } else {
            throw new Error(
                `ManagedPromptCanonReplayJudge: invalid winner '${rawWinner}' in judge response (expected 'A', 'B', or 'Tie').`,
            );
        }
        return {
            Winner: winner,
            Rationale: (parsed?.rationale ?? parsed?.Rationale ?? '').trim(),
            JudgeModelID: res.modelSelectionInfo?.modelSelected?.ID ?? ModelID,
            JudgeVendor: VendorName,
            PromptRunID: res.promptRun?.ID ?? null,
        };
    }
}
