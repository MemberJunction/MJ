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

import crypto from 'node:crypto';
import {
    CompositeKey,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type EntityTransactionScope,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    LockAndReadProposalRowInTx,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIPromptRunEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { CleanAndParseJSON, EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';
import {
    GetProviderScopedAIEngine,
    IsEngineBoundToProvider,
    LearningPromptExecutionError,
} from '../learning/CanonLearningPromptUtils';
import { IsInferenceProviderModelVendor } from '../learning/CanonProviderModelBinding';

/** Managed prompt name used by {@link ManagedPromptCanonReplayResponder} (D34 / Finding 606). */
export const CANON_REPLAY_RESPONDER_PROMPT_NAME = 'Canon Replay Responder';
/** Managed prompt name used by {@link ManagedPromptCanonReplayJudge} (D34 / Finding 606). */
export const CANON_REPLAY_JUDGE_PROMPT_NAME = 'Canon Replay Pairwise Judge';

/** Entity-derived verification method union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalVerificationMethod = MJAIAgentLearningCycleProposalEntity['VerificationMethod'];

/** Proposal statuses eligible for counterfactual replay verification (both pre-spend and locked settlement, Opus R14-H1 / Astra R14-M6). */
export const ELIGIBLE_REPLAY_PROPOSAL_STATUSES: ReadonlySet<MJAIAgentLearningCycleProposalEntity['Status']> = new Set<
    MJAIAgentLearningCycleProposalEntity['Status']
>(['Draft', 'Awaiting Approval']);

interface ReplayTransactionalSqlProvider {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
    ExecuteSQL?: unknown;
}

function asReplayTransactionalSqlProvider(provider: IMetadataProvider | undefined): ReplayTransactionalSqlProvider {
    return (provider ?? {}) as ReplayTransactionalSqlProvider;
}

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
    /** Pins this arm to the paired arm's executed model ID so a trial never mixes models (Finding 1188). */
    readonly PinnedModelID?: string;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
}

/** Output returned by {@link ICanonReplayResponder.ProduceAnswer}. */
export interface CanonReplayResponderOutput {
    readonly Answer: string;
    readonly ModelID: string;
    readonly Vendor: string;
    readonly PromptRunID?: string | null;
    /** Exact USD spend reported by the prompt run, `null` if unknown (A2), or `undefined` if untracked. */
    readonly CostUSD?: number | null;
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
    /** Vendors that MUST be excluded when choosing the judge model (responder + proposer, Finding 1181). */
    readonly ExcludedVendors?: readonly string[];
    /** Model IDs that MUST be excluded when choosing the judge model (proposer + responder, Opus R15-H8). */
    readonly ExcludedModelIDs?: readonly string[];
    /** Pins the BA judge call strictly to the exact executed AB judge model/vendor (Astra R15-M15). */
    readonly PinnedModelID?: string;
    readonly PinnedVendorName?: string;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
}

/** Output returned by {@link ICanonReplayJudge.JudgePair}. */
export interface CanonReplayJudgeOutput {
    readonly Winner: CanonReplayJudgeChoice;
    readonly Rationale: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly PromptRunID?: string | null;
    /** Exact USD spend reported by the prompt run, `null` if unknown (A2), or `undefined` if untracked. */
    readonly CostUSD?: number | null;
}

/** Injectable cross-vendor judge comparing two candidate answers in a given presentation order. */
export interface ICanonReplayJudge {
    JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput>;
}

/**
 * Structured per-trial audit record persisted inside `VerificationEvidence` JSON.
 * Per Decisions A65 & A66, stores `TrialID`, `SourceAgentRunID`, verdicts, models/vendors, and
 * `PromptRunID` links only — NEVER conversation question text or free-text judge rationales.
 */
export interface CanonReplayTrialEvidence {
    readonly TrialID: string;
    readonly SourceAgentRunID: string | null;
    readonly ResponderModelID: string;
    readonly WithConceptModelID: string;
    readonly WithoutConceptModelID: string;
    readonly ResponderVendor: string;
    readonly JudgeModelID: string;
    readonly JudgeVendor: string;
    readonly ABVerdict: CanonReplayJudgeChoice;
    readonly BAVerdict: CanonReplayJudgeChoice;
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
    readonly VerifiedContentFingerprint?: string | null;
    readonly ProposingModelVendor: string | null;
    readonly RequestedTrialsCount: number;
    readonly TrialsTruncated: boolean;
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
    /** Optional full list of excluded proposing vendors (e.g., all active inference vendors of an unattributed graph proposal, Opus R13-H2). */
    readonly ProposingModelVendors?: readonly string[];
    /** Optional trial cap (default `50`). */
    readonly MaxTrials?: number;
    /** Optional USD budget cap enforced across responder + judge calls (Opus R3-M5 / Canon A2). */
    readonly MaxCostUSD?: number;
    /** Optional execution timestamp override (default `new Date()`). */
    readonly ExecutedAt?: Date;
    /** When `false`, updates proposal properties without calling `Proposal.Save()` (default `true`). */
    readonly SaveProposal?: boolean;
    /**
     * Optional pre-save reload and validation hook invoked after model calls and immediately before
     * stamping replay fields (Findings 1199 & 1202): MUST return a freshly loaded proposal entity so
     * concurrent status or AI reviewer updates written during the 4*N model calls are never clobbered.
     */
    readonly ReloadAndVerifyBeforeSave?: (
        proposal: MJAIAgentLearningCycleProposalEntity,
    ) => Promise<MJAIAgentLearningCycleProposalEntity>;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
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
    /** Cumulative USD spend observed across responder and judge calls. */
    readonly TotalCostUSD?: number;
    /** True when execution stopped because `MaxCostUSD` was reached (or `<= 0`). */
    readonly StoppedAtCostCap?: boolean;
    /** True when execution stopped fail-closed due to unknown model cost (Canon A2). */
    readonly StoppedForUnknownCost?: boolean;
}

function normalizeVendor(vendor: string | null | undefined): string {
    return (vendor ?? '').trim().toLowerCase();
}

/** Enforces D34 cross-vendor judge separation, failing closed on empty or matching responder/proposer vendors. */
export function AssertCrossVendorJudgeSeparation(
    judgeVendor: string,
    responderVendor: string,
    proposingModelVendor?: string | readonly string[] | null,
): void {
    const normJudge = normalizeVendor(judgeVendor);
    if (normJudge.length === 0) {
        throw new Error('CanonReplayVerifier: JudgeVendor is required and cannot be empty (cross-vendor judge separation, D34).');
    }
    const normResponder = normalizeVendor(responderVendor);
    if (normResponder.length === 0) {
        throw new Error('CanonReplayVerifier: ResponderVendor is required and cannot be empty (cross-vendor judge separation, D34).');
    }
    if (normJudge === normResponder) {
        throw new Error(
            `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ResponderVendor ('${responderVendor}') (D34).`,
        );
    }
    const proposingList = Array.isArray(proposingModelVendor) ? proposingModelVendor : proposingModelVendor ? [proposingModelVendor] : [];
    for (const candidateProposer of proposingList) {
        const normProposer = normalizeVendor(candidateProposer);
        if (normProposer.length > 0 && normJudge === normProposer) {
            throw new Error(
                `CanonReplayVerifier: cross-vendor judge separation violated — JudgeVendor ('${judgeVendor}') must differ from ProposingModelVendor ('${candidateProposer}') (D34).`,
            );
        }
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
 * Computes an immutable SHA-256 verification-input fingerprint over the proposal fields that
 * counterfactual replay evaluates (Astra R11-M4). Re-checked right before stamping replay evidence
 * so concurrent edits to a Draft/Awaiting Approval proposal can never receive stale verification.
 */
export function ComputeCanonReplayProposalFingerprint(
    proposal: Pick<
        MJAIAgentLearningCycleProposalEntity,
        | 'ProposalType'
        | 'Title'
        | 'Claim'
        | 'Rationale'
        | 'ProblemKey'
        | 'ProposedPayload'
        | 'TargetAgentID'
        | 'CompanyID'
        | 'UserID'
        | 'PrimaryScopeEntityID'
        | 'PrimaryScopeRecordID'
        | 'AppliedGraphConceptID'
        | 'AppliedGraphEdgeID'
        | 'AppliedNoteID'
        | 'AppliedSkillID'
        | 'AppliedEntityID'
        | 'AppliedRecordID'
        | 'ProposingModelID'
    > &
        Partial<
            Pick<
                MJAIAgentLearningCycleProposalEntity,
                'GeneratorMetadata' | 'SecondaryScopes' | 'TestablePrediction'
            >
        >,
): string {
    const canonical = JSON.stringify({
        ProposalType: proposal.ProposalType ?? null,
        Title: proposal.Title ?? null,
        Claim: proposal.Claim ?? null,
        Rationale: proposal.Rationale ?? null,
        ProblemKey: proposal.ProblemKey ?? null,
        ProposedPayload: proposal.ProposedPayload ?? null,
        TargetAgentID: proposal.TargetAgentID ?? null,
        CompanyID: proposal.CompanyID ?? null,
        UserID: proposal.UserID ?? null,
        PrimaryScopeEntityID: proposal.PrimaryScopeEntityID ?? null,
        PrimaryScopeRecordID: proposal.PrimaryScopeRecordID ?? null,
        SecondaryScopes: proposal.SecondaryScopes ?? null,
        TestablePrediction: proposal.TestablePrediction ?? null,
        GeneratorMetadata: proposal.GeneratorMetadata ?? null,
        AppliedGraphConceptID: proposal.AppliedGraphConceptID ?? null,
        AppliedGraphEdgeID: proposal.AppliedGraphEdgeID ?? null,
        AppliedNoteID: proposal.AppliedNoteID ?? null,
        AppliedSkillID: proposal.AppliedSkillID ?? null,
        AppliedEntityID: proposal.AppliedEntityID ?? null,
        AppliedRecordID: proposal.AppliedRecordID ?? null,
        ProposingModelID: proposal.ProposingModelID ?? null,
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
}

function extractPromptRunIdsFromProposalMetadata(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ProposedPayload' | 'GeneratorMetadata'>,
): {
    readonly PromptRunIDs: string[];
    readonly HasExplicitAuthorMetadata: boolean;
    readonly ExplicitVendorName: string | null;
    readonly ExplicitVendorID: string | null;
} {
    const ids = new UUIDSet();
    let hasExplicitAuthorMetadata = false;
    let explicitVendorName: string | null = null;
    let explicitVendorId: string | null = null;
    // Astra R12-M7 / R13-M6 / Opus R12-L5: Trust ONLY server-authored GeneratorMetadata (NEVER mutable
    // ProposedPayload or multi-role promptRunIds arrays that include falsifier/judge runs).
    const raw = proposal.GeneratorMetadata;
    if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = CleanAndParseJSON<Record<string, unknown>>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const authorKeys = ['synthesizerPromptRunId', 'proposerPromptRunId', 'proposingPromptRunId', 'promptRunId'];
            for (const key of authorKeys) {
                if (Object.prototype.hasOwnProperty.call(parsed, key)) {
                    hasExplicitAuthorMetadata = true;
                }
                const v = parsed[key];
                if (typeof v === 'string' && v.trim().length > 0) ids.Add(v.trim());
            }
            if (
                Object.prototype.hasOwnProperty.call(parsed, 'falsifierPromptRunId') ||
                Object.prototype.hasOwnProperty.call(parsed, 'judgePromptRunIds')
            ) {
                hasExplicitAuthorMetadata = true;
            }
            if (typeof parsed['proposingVendorId'] === 'string' && parsed['proposingVendorId'].trim()) {
                explicitVendorId = parsed['proposingVendorId'].trim();
            }
            if (typeof parsed['proposingVendor'] === 'string' && parsed['proposingVendor'].trim()) {
                explicitVendorName = parsed['proposingVendor'].trim();
            } else if (typeof parsed['proposingVendorName'] === 'string' && parsed['proposingVendorName'].trim()) {
                explicitVendorName = parsed['proposingVendorName'].trim();
            }
        }
    }
    return {
        PromptRunIDs: Array.from(ids),
        HasExplicitAuthorMetadata: hasExplicitAuthorMetadata,
        ExplicitVendorName: explicitVendorName,
        ExplicitVendorID: explicitVendorId,
    };
}

/**
 * Resolves the authoritative set of proposing vendor name(s) to exclude from D34 replay judging
 * (Opus R13-H2 / R14-M1; Astra R11-M3 / R12-M7 / R13-M6 / R14-H8):
 * - When `GeneratorMetadata` carries an explicit author run ID (`synthesizerPromptRunId`,
 *   `proposerPromptRunId`, `proposingPromptRunId`, or `promptRunId`), reads `MJ: AI Prompt Runs`
 *   under the system principal (preventing non-system caller RLS blind spots, Opus R14-M1) and
 *   validates `ModelID === ProposingModelID` + vendor resolution. A found run whose `ModelID`
 *   contradicts `ProposingModelID` or lacks a resolvable vendor fails closed.
 * - Whenever no verified prompt run narrows attribution to a single vendor (missing/purged run or
 *   unattributed graph proposal), conservatively excludes ALL inference vendors (active AND
 *   inactive historical bindings) for `ProposingModelID`, unioning any recorded vendor hint
 *   strictly additively (never allowing an unverified vendor name to narrow exclusions away from
 *   the model's real vendors, Astra R14-H8), and fails closed if zero inference vendors exist.
 */
export async function ResolveExcludedProposingVendorsForReplay(
    proposal: Pick<
        MJAIAgentLearningCycleProposalEntity,
        'ID' | 'ProposingModelID' | 'ProposedPayload' | 'GeneratorMetadata'
    >,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string[]> {
    const proposingModelId = proposal.ProposingModelID?.trim() || '';
    if (!proposingModelId) {
        return [];
    }
    const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
    const vendors = aiEngine.Vendors ?? [];
    const vendorNameById = (vendorId: string | null | undefined): string => {
        if (!vendorId?.trim()) return '';
        const hit = vendors.find((v) => v.ID && v.Name && UUIDsEqual(v.ID, vendorId));
        return hit?.Name?.trim() ?? '';
    };

    const prov = extractPromptRunIdsFromProposalMetadata(proposal);
    const verifiedRunVendors = new Set<string>();
    if (prov.PromptRunIDs.length > 0 && provider.EntityByName?.('MJ: AI Prompt Runs')) {
        // Opus R14-M1 / Astra R15-M14: Read ALL referenced author prompt runs under system principal
        // and validate EVERY returned row (never silently accepting the first match while ignoring a contradiction).
        const runReadUser =
            (await WellKnownUserSource.Instance?.GetSystemUser?.(provider).catch(() => null)) ?? contextUser;
        const rv = RunView.FromMetadataProvider(provider);
        const filter = prov.PromptRunIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const res = await rv.RunView<Pick<MJAIPromptRunEntity, 'ID' | 'ModelID' | 'VendorID'>>(
            {
                EntityName: 'MJ: AI Prompt Runs',
                Fields: ['ID', 'ModelID', 'VendorID'],
                ExtraFilter: `ID IN (${filter})`,
                IgnoreMaxRows: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            runReadUser,
        );
        if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
            for (const row of res.Results) {
                const resolved = row.VendorID ? vendorNameById(row.VendorID) : '';
                if (!row.ModelID || !UUIDsEqual(row.ModelID, proposingModelId) || !resolved) {
                    throw new CanonGovernanceError(
                        'MODEL_SEPARATION_VIOLATION',
                        `CanonReplayVerifier: explicit author prompt-run provenance (${prov.PromptRunIDs.join(', ')}) for proposal '${proposal.ID}' contradicted ProposingModelID '${proposingModelId}' or lacked a resolvable vendor (D34 fail-closed).`,
                    );
                }
                verifiedRunVendors.add(resolved);
            }
        }
    }

    // Opus R15-H8 / Astra R14-H8 / R15-M14: ALWAYS exclude EVERY inference vendor (active + historical)
    // of ProposingModelID unioned with all verified author-run vendors and any additive explicit hints,
    // so a model hosted on multiple vendors (e.g., Claude on Bedrock vs Anthropic) can NEVER judge itself.
    const isSecondary = !IsEngineBoundToProvider(AIEngine.Instance, provider);
    const vendorTypes = (aiEngine as { readonly VendorTypeDefinitions?: ReadonlyArray<{ ID: string; Name: string }> }).VendorTypeDefinitions;
    const inferenceVendors = new Set<string>(verifiedRunVendors);
    for (const mv of aiEngine.ModelVendors ?? []) {
        if (!mv.ModelID || !UUIDsEqual(mv.ModelID, proposingModelId)) continue;
        if (!IsInferenceProviderModelVendor(mv, vendorTypes, isSecondary)) continue;
        const name = (vendorNameById(mv.VendorID) || mv.Vendor?.trim() || '').trim();
        if (name) {
            inferenceVendors.add(name);
        }
    }
    if (inferenceVendors.size === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `CanonReplayVerifier: cannot establish proposing vendor exclusion set for model-authored proposal '${proposal.ID}' (ModelID '${proposingModelId}') — zero inference vendors found (D34 fail-closed).`,
        );
    }
    if (prov.ExplicitVendorID) {
        const explicitIdVendor = vendorNameById(prov.ExplicitVendorID);
        if (explicitIdVendor) {
            inferenceVendors.add(explicitIdVendor);
        }
    }
    if (prov.ExplicitVendorName) {
        inferenceVendors.add(prov.ExplicitVendorName);
    }
    return Array.from(inferenceVendors);
}

/** Resolves a single authoritative proposing vendor for D34 separation; fails closed when ambiguous. */
export async function ResolveAuthoritativeProposingVendorForReplay(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ProposingModelID' | 'ProposedPayload' | 'GeneratorMetadata'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const excluded = await ResolveExcludedProposingVendorsForReplay(proposal, contextUser, provider);
    if (excluded.length === 0) return null;
    if (excluded.length === 1) return excluded[0];
    throw new CanonGovernanceError(
        'MODEL_SEPARATION_VIOLATION',
        `CanonReplayVerifier: cannot establish a single proposing vendor for model-authored proposal '${proposal.ID}' (ModelID '${proposal.ProposingModelID ?? ''}') — immutable prompt-run provenance is missing and ${excluded.length} distinct inference vendor(s) exist (D34 fail-closed).`,
    );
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
    // Opus R14-H1 / Astra R14-M6: Enforce identical proposal-status eligibility before spending
    // and during locked settlement (both 'Draft' and 'Awaiting Approval' are eligible).
    if (params.Proposal.Status && !ELIGIBLE_REPLAY_PROPOSAL_STATUSES.has(params.Proposal.Status)) {
        throw new CanonGovernanceError(
            'INVALID_PROPOSAL_STATE',
            `CanonReplayVerifier: proposal '${params.Proposal.ID}' has status '${params.Proposal.Status}' and cannot be replayed (only Draft or Awaiting Approval proposals are eligible).`,
        );
    }

    const maxTrials = Math.max(
        MIN_REPLAY_TRIALS,
        Math.floor(params.MaxTrials ?? DEFAULT_MAX_REPLAY_TRIALS),
    );
    const requestedTrialsCount = params.Trials.length;
    const trialsToRun = params.Trials.slice(0, maxTrials);
    const trialsTruncated = requestedTrialsCount > trialsToRun.length;
    // Astra R11-M4: Capture immutable verification-input fingerprint BEFORE running paid AB/BA calls.
    const initialProposalFingerprint = ComputeCanonReplayProposalFingerprint(params.Proposal);

    const trialEvidences: CanonReplayTrialEvidence[] = [];
    let winsCount = 0;
    let lossesCount = 0;
    let tiesCount = 0;
    let positionBiasCount = 0;
    let totalCostUSD = 0;
    let stoppedAtCostCap = false;
    let stoppedForUnknownCost = false;
    const budgetCap = params.MaxCostUSD;

    const addCostAndCheckStop = (cost: number | null | undefined): boolean => {
        // Astra R4-H2: Under an active budgetCap, missing/undefined CostUSD is treated identically to
        // explicit null (unknown cost -> fail-closed A2 stop).
        if (cost === null || (cost === undefined && budgetCap !== undefined)) {
            if (budgetCap !== undefined) {
                stoppedForUnknownCost = true;
                stoppedAtCostCap = true;
                return true;
            }
            return false;
        }
        if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
            totalCostUSD = Math.round((totalCostUSD + cost) * 1_000_000) / 1_000_000;
        }
        if (budgetCap !== undefined && totalCostUSD >= budgetCap) {
            stoppedAtCostCap = true;
            return true;
        }
        return false;
    };

    const rethrowWithAccumulatedCost = (err: unknown): never => {
        // Astra R4-H2, R5-H11 / Opus R4-M5, R5-L2: Preserve known accrued spend AND independent
        // unknown-cost flag on EVERY post-dispatch exit (including cancellation, plain errors,
        // validation throws, and reload/save errors) so replay spend is never lost.
        if (err instanceof CanonGovernanceError && err.Code === 'CANCELLED') {
            const errKnown =
                typeof err.AccruedCostUSD === 'number' && Number.isFinite(err.AccruedCostUSD) && err.AccruedCostUSD >= 0
                    ? err.AccruedCostUSD
                    : 0;
            const combinedKnown = Math.round((totalCostUSD + errKnown) * 1_000_000) / 1_000_000;
            const combinedUnknown = stoppedForUnknownCost || err.HasUnknownCost === true;
            if (combinedKnown > 0 || combinedUnknown) {
                throw new CanonGovernanceError(
                    'CANCELLED',
                    err.message,
                    err.SafeMessage,
                    combinedKnown,
                    combinedUnknown,
                );
            }
            throw err;
        }
        if (err instanceof LearningPromptExecutionError) {
            const errKnown =
                typeof err.CostUSD === 'number' && Number.isFinite(err.CostUSD) && err.CostUSD >= 0
                    ? err.CostUSD
                    : 0;
            const combinedKnown = Math.round((totalCostUSD + errKnown) * 1_000_000) / 1_000_000;
            const combinedUnknown = stoppedForUnknownCost || err.HasUnknownCost || err.CostUSD === null;
            throw new LearningPromptExecutionError(err.message, {
                PromptRun: err.PromptRun,
                PromptRunID: err.PromptRunID,
                CostUSD: combinedKnown,
                HasUnknownCost: combinedUnknown,
                ModelID: err.ModelID,
            });
        }
        if (totalCostUSD > 0 || stoppedForUnknownCost) {
            if (err instanceof CanonGovernanceError) {
                throw new CanonGovernanceError(err.Code, err.message, err.SafeMessage, totalCostUSD, stoppedForUnknownCost);
            }
            const msg = err instanceof Error ? err.message : String(err);
            throw new LearningPromptExecutionError(msg, {
                CostUSD: totalCostUSD,
                HasUnknownCost: stoppedForUnknownCost,
            });
        }
        throw err;
    };

    // Astra R15-H10: Preflight SQL transaction capability BEFORE spending tokens on persistent replay.
    const preflightTx = asReplayTransactionalSqlProvider(params.Provider);
    if (
        params.SaveProposal !== false &&
        typeof preflightTx?.ExecuteSQL === 'function' &&
        !(preflightTx.SupportsEntityTransactions && typeof preflightTx.BeginEntityTransaction === 'function')
    ) {
        throw new CanonGovernanceError(
            'INVALID_PROPOSAL_STATE',
            `CanonReplayVerifier: persistent replay on SQL provider requires SupportsEntityTransactions + BeginEntityTransaction so status/content locks hold until save commits (Astra R15-H10).`,
        );
    }

    const proposingVendorsForSeparation = Array.from(
        new Set(
            [
                ...(params.ProposingModelVendors ?? []),
                ...(params.ProposingModelVendor ? [params.ProposingModelVendor] : []),
            ]
                .map((v) => v.trim())
                .filter((v) => v.length > 0),
        ),
    );

    if (budgetCap !== undefined && budgetCap <= 0) {
        stoppedAtCostCap = true;
    }

    try {
        for (const trial of stoppedAtCostCap ? [] : trialsToRun) {
            if (budgetCap !== undefined && totalCostUSD >= budgetCap) {
                stoppedAtCostCap = true;
                break;
            }
            AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
            // Finding 1188 (D34): run the first arm to establish the executed model, then pin the
            // control arm to that exact same ModelID so a transient failover never compares two models.
            const withAns = await params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: candidateText,
                IncludeCandidate: true,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                AbortSignal: params.AbortSignal,
            });
            if (addCostAndCheckStop(withAns.CostUSD)) {
                break;
            }
            AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
            const withoutAns = await params.Responder.ProduceAnswer({
                Trial: trial,
                CandidateConceptText: null,
                IncludeCandidate: false,
                PinnedModelID: withAns.ModelID,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                AbortSignal: params.AbortSignal,
            });
            if (addCostAndCheckStop(withoutAns.CostUSD)) {
                break;
            }
            if (!UUIDsEqual(withAns.ModelID, withoutAns.ModelID)) {
                throw new Error(
                    `CanonReplayVerifier: paired counterfactual arms executed on different models ('${withAns.ModelID}' vs '${withoutAns.ModelID}') for trial '${trial.TrialID}'; refusing invalid comparison (Finding 1188).`,
                );
            }

            const excludedJudgeVendors = Array.from(
                new Set(
                    [withAns.Vendor, withoutAns.Vendor, ...proposingVendorsForSeparation]
                        .map((v) => v.trim())
                        .filter((v) => v.length > 0),
                ),
            );

            const excludedJudgeModels = Array.from(
                new Set(
                    [params.Proposal.ProposingModelID, withAns.ModelID, withoutAns.ModelID]
                        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                        .map((id) => id.trim()),
                ),
            );
            const assertJudgeModelDistinct = (judgeModelId: string, order: 'AB' | 'BA'): void => {
                for (const forbidden of excludedJudgeModels) {
                    if (judgeModelId && UUIDsEqual(judgeModelId, forbidden)) {
                        throw new CanonGovernanceError(
                            'MODEL_SEPARATION_VIOLATION',
                            `CanonReplayVerifier: ${order} judge ModelID '${judgeModelId}' matches proposing or responder ModelID '${forbidden}' (D33/D34 model separation, Opus R15-H8).`,
                        );
                    }
                }
            };

            AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
            const abJudge = await params.Judge.JudgePair({
                Trial: trial,
                AnswerA: withAns.Answer,
                AnswerB: withoutAns.Answer,
                Order: 'AB',
                ExcludedVendors: excludedJudgeVendors,
                ExcludedModelIDs: excludedJudgeModels,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                AbortSignal: params.AbortSignal,
            });
            if (addCostAndCheckStop(abJudge.CostUSD)) {
                break;
            }
            AssertCrossVendorJudgeSeparation(abJudge.JudgeVendor, withAns.Vendor, proposingVendorsForSeparation);
            AssertCrossVendorJudgeSeparation(abJudge.JudgeVendor, withoutAns.Vendor, proposingVendorsForSeparation);
            assertJudgeModelDistinct(abJudge.JudgeModelID, 'AB');

            AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
            // Astra R15-M15: Pin BA strictly to AB's executed (ModelID, Vendor) so failover cannot pair two different judges.
            const baJudge = await params.Judge.JudgePair({
                Trial: trial,
                AnswerA: withoutAns.Answer,
                AnswerB: withAns.Answer,
                Order: 'BA',
                ExcludedVendors: excludedJudgeVendors,
                ExcludedModelIDs: excludedJudgeModels,
                PinnedModelID: abJudge.JudgeModelID,
                PinnedVendorName: abJudge.JudgeVendor,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                AbortSignal: params.AbortSignal,
            });
            const stoppedAfterTrial = addCostAndCheckStop(baJudge.CostUSD);
            AssertCrossVendorJudgeSeparation(baJudge.JudgeVendor, withAns.Vendor, proposingVendorsForSeparation);
            AssertCrossVendorJudgeSeparation(baJudge.JudgeVendor, withoutAns.Vendor, proposingVendorsForSeparation);
            assertJudgeModelDistinct(baJudge.JudgeModelID, 'BA');
            if (
                !UUIDsEqual(abJudge.JudgeModelID, baJudge.JudgeModelID) ||
                normalizeVendor(abJudge.JudgeVendor) !== normalizeVendor(baJudge.JudgeVendor)
            ) {
                throw new CanonGovernanceError(
                    'MODEL_SEPARATION_VIOLATION',
                    `CanonReplayVerifier: paired AB/BA judge mismatch for trial '${trial.TrialID}' (AB='${abJudge.JudgeModelID}'/'${abJudge.JudgeVendor}' vs BA='${baJudge.JudgeModelID}'/'${baJudge.JudgeVendor}', Astra R15-M15).`,
                );
            }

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
                SourceAgentRunID: trial.SourceAgentRunID ?? null,
                ResponderModelID: withAns.ModelID,
                WithConceptModelID: withAns.ModelID,
                WithoutConceptModelID: withoutAns.ModelID,
                ResponderVendor: withAns.Vendor,
                JudgeModelID: abJudge.JudgeModelID,
                JudgeVendor: abJudge.JudgeVendor,
                ABVerdict: abJudge.Winner,
                BAVerdict: baJudge.Winner,
                Outcome: reconciled.Outcome,
                PositionBiasDetected: reconciled.PositionBiasDetected,
                WithConceptPromptRunID: withAns.PromptRunID ?? null,
                WithoutConceptPromptRunID: withoutAns.PromptRunID ?? null,
                ABJudgePromptRunID: abJudge.PromptRunID ?? null,
                BAJudgePromptRunID: baJudge.PromptRunID ?? null,
            });
            if (stoppedAfterTrial) {
                break;
            }
        }

        const trialsCount = trialEvidences.length;
        const winDelta = trialsCount > 0 ? roundDecimal64((winsCount - lossesCount) / trialsCount) : 0;
        const executedAt = params.ExecutedAt ?? new Date();

        const evidence: CanonReplayVerificationEvidence = {
            Version: 1,
            Method: COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD,
            ProposalID: params.Proposal.ID,
            VerifiedContentFingerprint: initialProposalFingerprint,
            // Opus R14-L7: Populate proposing vendor(s) in evidence even when multiple vendors were excluded.
            ProposingModelVendor:
                params.ProposingModelVendor?.trim() ||
                (proposingVendorsForSeparation.length > 0 ? proposingVendorsForSeparation.join(', ') : null),
            RequestedTrialsCount: requestedTrialsCount,
            TrialsTruncated: trialsTruncated || trialsCount < trialsToRun.length,
            TrialsCount: trialsCount,
            WinsCount: winsCount,
            LossesCount: lossesCount,
            TiesCount: tiesCount,
            PositionBiasCount: positionBiasCount,
            WinDelta: winDelta,
            ExecutedAt: executedAt.toISOString(),
            Trials: trialEvidences,
        };

        if (trialsCount === 0) {
            return {
                Proposal: params.Proposal,
                ReplayTrialsCount: 0,
                ReplayWinsCount: 0,
                ReplayLossesCount: 0,
                ReplayTiesCount: 0,
                ReplayWinDelta: 0,
                Evidence: evidence,
                TotalCostUSD: totalCostUSD,
                StoppedAtCostCap: stoppedAtCostCap,
                StoppedForUnknownCost: stoppedForUnknownCost,
            };
        }

        const applyReplayFields = (target: MJAIAgentLearningCycleProposalEntity): void => {
            target.VerificationMethod = COUNTERFACTUAL_REPLAY_VERIFICATION_METHOD;
            target.ReplayTrialsCount = trialsCount;
            target.ReplayWinsCount = winsCount;
            target.ReplayLossesCount = lossesCount;
            target.ReplayWinDelta = winDelta;
            target.VerificationEvidence = JSON.stringify(evidence);
        };

        AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
        let targetProposal = params.Proposal;
        if (params.SaveProposal !== false) {
            // Astra R12-M8 / Opus R12-L6: Check SupportsEntityTransactions + BeginEntityTransaction
            // (matching RunInEntityTransaction) and acquire LockAndReadProposalRowInTx BEFORE
            // reloading, comparing fingerprint, and stamping verification evidence.
            const transactable = asReplayTransactionalSqlProvider(params.Provider);
            const supportsEntityTx = Boolean(
                transactable?.SupportsEntityTransactions && typeof transactable.BeginEntityTransaction === 'function',
            );
            const runAtomicStamp = async (): Promise<void> => {
                if (typeof transactable?.ExecuteSQL === 'function') {
                    const lockedRow = await LockAndReadProposalRowInTx(
                        params.Proposal.ID,
                        params.ContextUser,
                        params.Provider,
                        'VerifyProposalByReplay',
                    );
                    // Opus R14-H1 / Astra R13-M7 / R14-M6: Admit the exact same eligible status set
                    // ('Draft', 'Awaiting Approval') under lock as before spending.
                    if (lockedRow && !ELIGIBLE_REPLAY_PROPOSAL_STATUSES.has(lockedRow.Status)) {
                        throw new CanonGovernanceError(
                            'INVALID_PROPOSAL_STATE',
                            `CanonReplayVerifier: proposal '${params.Proposal.ID}' transitioned out of eligible replay status (Status='${lockedRow.Status}') while replay was running; refusing to stamp stale verification evidence.`,
                        );
                    }
                }
                if (params.ReloadAndVerifyBeforeSave) {
                    targetProposal = await params.ReloadAndVerifyBeforeSave(params.Proposal);
                } else if (
                    supportsEntityTx &&
                    typeof (params.Provider as { GetEntityObject?: unknown }).GetEntityObject === 'function'
                ) {
                    const reloaded = await params.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                        PROPOSAL_LEDGER_ENTITY,
                        params.ContextUser,
                    );
                    // Astra R13-M7: Require a successful authoritative reload under the lock; never
                    // fall back to stamping the stale pre-replay entity when InnerLoad fails.
                    if (!(await reloaded.InnerLoad(CompositeKey.FromID(params.Proposal.ID)))) { // first-pk-ok: single PK ID
                        throw new CanonGovernanceError(
                            'INVALID_PROPOSAL_STATE',
                            `CanonReplayVerifier: authoritative reload of proposal '${params.Proposal.ID}' failed under transaction lock; refusing to stamp stale verification evidence.`,
                        );
                    }
                    if (reloaded.Status && !ELIGIBLE_REPLAY_PROPOSAL_STATUSES.has(reloaded.Status)) {
                        throw new CanonGovernanceError(
                            'INVALID_PROPOSAL_STATE',
                            `CanonReplayVerifier: reloaded proposal '${reloaded.ID}' has ineligible status '${reloaded.Status}' (expected Draft or Awaiting Approval); refusing to stamp stale verification evidence.`,
                        );
                    }
                    targetProposal = reloaded;
                }
                const liveFingerprint = ComputeCanonReplayProposalFingerprint(targetProposal);
                if (liveFingerprint !== initialProposalFingerprint) {
                    throw new CanonGovernanceError(
                        'INVALID_PROPOSAL_STATE',
                        `CanonReplayVerifier: proposal '${targetProposal.ID}' content/targets changed while replay was running; refusing to stamp stale verification evidence (Astra R11-M4 / R12-M8).`,
                    );
                }
                AssertCanonOperationNotAborted(params.AbortSignal, 'VerifyProposalByReplay');
                applyReplayFields(targetProposal);
                const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: targetProposal.ContextCurrentUser?.ID ?? params.ContextUser.ID,
                        targetRecordId: targetProposal.ID,
                    },
                    () => targetProposal.Save(),
                );
                if (!saved) {
                    throw new Error(
                        `CanonReplayVerifier: failed saving replay verification results for proposal '${targetProposal.ID}': ${targetProposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            };
            if (supportsEntityTx) {
                await RunInEntityTransaction(transactable as Parameters<typeof RunInEntityTransaction>[0], runAtomicStamp);
            } else {
                await runAtomicStamp();
            }
        } else {
            applyReplayFields(targetProposal);
        }

        return {
            Proposal: targetProposal,
            ReplayTrialsCount: trialsCount,
            ReplayWinsCount: winsCount,
            ReplayLossesCount: lossesCount,
            ReplayTiesCount: tiesCount,
            ReplayWinDelta: winDelta,
            Evidence: evidence,
            TotalCostUSD: totalCostUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            StoppedForUnknownCost: stoppedForUnknownCost,
        };
    } catch (err: unknown) {
        rethrowWithAccumulatedCost(err);
    }
}
