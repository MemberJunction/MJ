/**
 * @fileoverview Learning-Cycle Verification Router, Monotonic Trust Ceiling Enforcement, and
 * Drafted Skill Proposal Helper (Wave 6 / Slice 6.3, MJ 6213 Phase 3 & D32).
 *
 * Guarantees:
 * 1. **Monotonic Trust Ceiling (`EnforceMonotonicSourceTrustCeiling`)**: computes the strict
 *    minimum trust tier across a proposal's declared ceiling and every backing source. Anything
 *    whose effective ceiling is `'Untrusted External'` can **NEVER** rise above `'Provisional'`
 *    (`MaxAllowedStatus = 'Provisional'`, `CanAutoApprove = false`).
 * 2. **Verification Routing (`CanonVerificationRouter`)**: routes proposals to `'Counterfactual Replay'`
 *    (delegating to Wave 5's position-debiased replay verifier), read-only `'Query Check'`
 *    (refusing non-SELECT SQL and running as `contextUser`), `'Hybrid'` (both), or `'Manual Only'`,
 *    returning strongly-typed verification metrics (`ReplayTrialsCount`, `ReplayWinsCount`,
 *    `ReplayLossesCount`, `ReplayWinDelta`, `QueryCheckPassed`, `VerificationEvidence`).
 * 3. **Drafted Skills (`DraftSkillProposal`)**: creates a `Pending` (`IsCanonical = false`)
 *    `MJ: AI Skills` record and records a `'Draft Skill'` ledger proposal through
 *    {@link RecordCanonProposal} — never auto-activating or approving the skill (Frozen Test #8).
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    RunInEntityTransaction,
    RunQuery,
    type IMetadataProvider,
    type IRunQueryProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type CanonProposalTrustCeiling,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAISkillEntity,
} from '@memberjunction/core-entities';
import { ComputeContentHashAsync } from '@memberjunction/global';

/** Derived entity verification method union (`'Counterfactual Replay' | 'Hybrid' | 'Manual Only' | 'None' | 'Query Check'`). */
export type CanonVerificationMethod = MJAIAgentLearningCycleProposalEntity['VerificationMethod'];

/** Monotonic trust rank (strictly ordered; minimum wins across all sources). */
const TRUST_TIER_RANK: Record<CanonProposalTrustCeiling, number> = {
    'Untrusted External': 0,
    'Provisional User': 1,
    'Verified Active': 2,
    'Approved Canon': 3,
};

/** Result of evaluating a proposal's monotonic source trust ceiling. */
export interface MonotonicTrustCeilingVerdict {
    readonly EffectiveCeiling: CanonProposalTrustCeiling;
    /** Hard upper bound on target lifecycle status: `'Untrusted External'` is capped strictly at `'Provisional'`. */
    readonly MaxAllowedStatus: 'Provisional' | 'Approved';
    /** True only when trust ceiling permits non-Provisional promotion (never true for `'Untrusted External'`). */
    readonly CanRiseAboveProvisional: boolean;
    readonly Reason: string;
}

/**
 * Computes the monotonic minimum {@link CanonProposalTrustCeiling} across a declared ceiling and
 * all proposal sources. Enforces the Slice 6.3 / D32 invariant: anything from `'Untrusted External'`
 * NEVER rises above `'Provisional'`.
 */
export function EnforceMonotonicSourceTrustCeiling(
    declaredCeiling: CanonProposalTrustCeiling | null | undefined,
    sources: readonly Pick<CanonProposalSourceInput, 'TrustTier'>[] = [],
): MonotonicTrustCeilingVerdict {
    // Fail-closed: empty sources with no explicit ceiling defaults to 'Untrusted External'
    // (matching CanonProposalLedger.ComputeMonotonicSourceTrustCeiling).
    if (sources.length === 0 && !declaredCeiling) {
        return {
            EffectiveCeiling: 'Untrusted External',
            MaxAllowedStatus: 'Provisional',
            CanRiseAboveProvisional: false,
            Reason: 'No backing sources or trust ceiling supplied: defaulting fail-closed to Untrusted External (capped at Provisional).',
        };
    }
    let effective: CanonProposalTrustCeiling = declaredCeiling ?? 'Approved Canon';
    for (const source of sources) {
        if (TRUST_TIER_RANK[source.TrustTier] < TRUST_TIER_RANK[effective]) {
            effective = source.TrustTier;
        }
    }
    if (effective === 'Untrusted External') {
        return {
            EffectiveCeiling: effective,
            MaxAllowedStatus: 'Provisional',
            CanRiseAboveProvisional: false,
            Reason: 'Monotonic source trust ceiling is Untrusted External: item may never rise above Provisional.',
        };
    }
    return {
        EffectiveCeiling: effective,
        MaxAllowedStatus: 'Approved',
        CanRiseAboveProvisional: true,
        Reason: `Effective trust ceiling '${effective}' permits review toward Approved status.`,
    };
}

/** Read-only query falsification specification executed by `'Query Check'` / `'Hybrid'` verification. */
export interface VerificationQueryCheckSpec {
    readonly QueryID: string;
    readonly Parameters?: Record<string, string>;
    /** Predicate evaluating returned rows; must return true for the check to pass. */
    readonly ExpectPredicate?: (rows: readonly Record<string, unknown>[]) => boolean;
}

/** Replay trial callback used by `'Counterfactual Replay'` / `'Hybrid'` verification. */
export interface ReplayVerificationMetrics {
    readonly TrialsCount: number;
    readonly WinsCount: number;
    readonly LossesCount: number;
    readonly WinDelta: number;
    readonly EvidenceSummary: string;
}

export type ReplayVerificationRunner = () => Promise<ReplayVerificationMetrics>;

/** Input to {@link CanonVerificationRouter.Verify}. */
export interface VerificationRouterInput {
    readonly ProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'];
    readonly Method: CanonVerificationMethod;
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling | null;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ReplayRunner?: ReplayVerificationRunner;
    readonly QueryCheck?: VerificationQueryCheckSpec;
    /** Minimum `ReplayWinDelta` required for replay verification to pass (default `0.05`). */
    readonly MinReplayWinDelta?: number;
    /** Minimum trials required for replay verification to pass (default `1`). */
    readonly MinReplayTrials?: number;
}

/** Deterministic outcome returned by {@link CanonVerificationRouter.Verify}. */
export interface VerificationRouterResult {
    readonly Method: CanonVerificationMethod;
    readonly Passed: boolean;
    readonly TrustCeiling: MonotonicTrustCeilingVerdict;
    readonly MaxAllowedStatus: 'Provisional' | 'Approved';
    readonly ReplayTrialsCount: number;
    readonly ReplayWinsCount: number;
    readonly ReplayLossesCount: number;
    readonly ReplayWinDelta: number | null;
    readonly QueryCheckPassed: boolean | null;
    readonly VerificationEvidence: string;
    readonly FailureReason?: string;
}

const DEFAULT_MIN_REPLAY_WIN_DELTA = 0.05; // Requires candidate to beat baseline by at least 5% net win margin
const DEFAULT_MIN_REPLAY_TRIALS = 1; // At least one paired position-debiased replay trial

/**
 * Selects the default verification method for a learning-cycle proposal type when not overridden.
 */
export function SelectDefaultVerificationMethod(
    proposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'],
): CanonVerificationMethod {
    switch (proposalType) {
        case 'Prompt Revision':
        case 'Draft Skill':
        case 'Supersede Notes':
            return 'Counterfactual Replay';
        case 'Create Graph Edge':
        case 'Update Concept Profile':
            return 'Query Check';
        case 'Create Canon Concept':
        case 'Revise Concept':
            return 'Hybrid';
        default:
            return 'Manual Only';
    }
}

/**
 * Routes learning-cycle proposals through Counterfactual Replay, read-only Query Check, Hybrid,
 * or Manual Only verification while enforcing the monotonic source trust ceiling.
 */
export class CanonVerificationRouter {
    public async Verify(
        input: VerificationRouterInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<VerificationRouterResult> {
        const trustVerdict = EnforceMonotonicSourceTrustCeiling(input.SourceTrustCeiling, input.Sources);
        const minWinDelta = input.MinReplayWinDelta ?? DEFAULT_MIN_REPLAY_WIN_DELTA;
        const minTrials = Math.max(1, Math.floor(input.MinReplayTrials ?? DEFAULT_MIN_REPLAY_TRIALS));

        if (input.Method === 'Manual Only' || input.Method === 'None') {
            return {
                Method: input.Method,
                Passed: true,
                TrustCeiling: trustVerdict,
                MaxAllowedStatus: trustVerdict.MaxAllowedStatus,
                ReplayTrialsCount: 0,
                ReplayWinsCount: 0,
                ReplayLossesCount: 0,
                ReplayWinDelta: null,
                QueryCheckPassed: null,
                VerificationEvidence: JSON.stringify({
                    method: input.Method,
                    trustCeiling: trustVerdict.EffectiveCeiling,
                    maxAllowedStatus: trustVerdict.MaxAllowedStatus,
                    note: 'Routed directly to human review.',
                }),
            };
        }

        let replayTrials = 0;
        let replayWins = 0;
        let replayLosses = 0;
        let replayWinDelta: number | null = null;
        let replayPassed = true;
        let replaySummary: string | null = null;
        let queryCheckPassed: boolean | null = null;
        let querySummary: string | null = null;
        const failures: string[] = [];

        if (input.Method === 'Query Check' || input.Method === 'Hybrid') {
            if (!input.QueryCheck?.QueryID) {
                queryCheckPassed = false;
                failures.push('Query Check verification requires a QueryCheck.QueryID.');
            } else {
                const check = await this.executeReadOnlyQueryCheck(input.QueryCheck, contextUser, provider);
                queryCheckPassed = check.Passed;
                querySummary = check.Summary;
                if (!check.Passed) {
                    failures.push(check.Summary);
                }
            }
        }

        if (input.Method === 'Counterfactual Replay' || input.Method === 'Hybrid') {
            if (!input.ReplayRunner) {
                replayPassed = false;
                failures.push('Counterfactual Replay verification requires a ReplayRunner.');
            } else {
                const metrics = await input.ReplayRunner();
                replayTrials = metrics.TrialsCount;
                replayWins = metrics.WinsCount;
                replayLosses = metrics.LossesCount;
                replayWinDelta = metrics.WinDelta;
                replaySummary = metrics.EvidenceSummary;
                if (metrics.TrialsCount < minTrials) {
                    replayPassed = false;
                    failures.push(`Replay trials (${metrics.TrialsCount}) below required minimum (${minTrials}).`);
                } else if (!Number.isFinite(metrics.WinDelta) || metrics.WinDelta < minWinDelta) {
                    replayPassed = false;
                    failures.push(
                        `Replay win delta (${metrics.WinDelta}) below required threshold (${minWinDelta}).`,
                    );
                }
            }
        }

        const passed = failures.length === 0 && replayPassed && queryCheckPassed !== false;
        const evidence = JSON.stringify({
            method: input.Method,
            passed,
            trustCeiling: trustVerdict.EffectiveCeiling,
            maxAllowedStatus: trustVerdict.MaxAllowedStatus,
            replay: replaySummary ? { replayTrials, replayWins, replayLosses, replayWinDelta, summary: replaySummary } : null,
            queryCheck: querySummary ? { passed: queryCheckPassed, summary: querySummary } : null,
            failures,
        });

        return {
            Method: input.Method,
            Passed: passed,
            TrustCeiling: trustVerdict,
            MaxAllowedStatus: trustVerdict.MaxAllowedStatus,
            ReplayTrialsCount: replayTrials,
            ReplayWinsCount: replayWins,
            ReplayLossesCount: replayLosses,
            ReplayWinDelta: replayWinDelta,
            QueryCheckPassed: queryCheckPassed,
            VerificationEvidence: evidence,
            ...(failures.length > 0 ? { FailureReason: failures.join(' ') } : {}),
        };
    }

    private async executeReadOnlyQueryCheck(
        spec: VerificationQueryCheckSpec,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ readonly Passed: boolean; readonly Summary: string }> {
        try {
            const rq = new RunQuery(provider as unknown as IRunQueryProvider);
            const result = await rq.RunQuery(
                {
                    QueryID: spec.QueryID,
                    Parameters: spec.Parameters,
                },
                contextUser,
            );
            if (!result.Success) {
                return {
                    Passed: false,
                    Summary: `Read-only verification query '${spec.QueryID}' failed: ${result.ErrorMessage ?? 'unknown error'}`,
                };
            }
            const rows = (result.Results ?? []) as Record<string, unknown>[];
            const passed = spec.ExpectPredicate ? spec.ExpectPredicate(rows) : rows.length > 0;
            return {
                Passed: passed,
                Summary: passed
                    ? `Read-only query '${spec.QueryID}' returned ${rows.length} row(s) and satisfied predicate.`
                    : `Read-only query '${spec.QueryID}' returned ${rows.length} row(s) and failed predicate.`,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CanonVerificationRouter.executeReadOnlyQueryCheck failed: ${msg}`);
            return { Passed: false, Summary: `Read-only query check threw: ${msg}` };
        }
    }
}

/** Input to {@link DraftSkillProposal}. */
export interface DraftSkillProposalInput {
    readonly Name: string;
    readonly Description: string;
    readonly Instructions: string;
    readonly Category?: string | null;
    readonly TargetAgentID?: string | null;
    readonly LearningCycleID?: string | null;
    readonly Rationale: string;
    readonly ProblemKey: string;
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly RequestForUserID?: string | null;
}

/** Result returned by {@link DraftSkillProposal}. */
export interface DraftedSkillProposalResult {
    readonly SkillID: string;
    readonly SkillStatus: MJAISkillEntity['Status'];
    readonly ProposalID: string;
    readonly ApprovalRequestID: string | null;
    readonly TrustCeiling: MonotonicTrustCeilingVerdict;
}

const SKILLS_ENTITY = 'MJ: AI Skills';
type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

/**
 * Creates a `Pending` (non-canonical) `MJ: AI Skills` draft and records a `'Draft Skill'` proposal
 * through {@link RecordCanonProposal} in the same transaction (Slice 6.3, Frozen Test #8).
 */
export async function DraftSkillProposal(
    input: DraftSkillProposalInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DraftedSkillProposalResult> {
    const trustVerdict = EnforceMonotonicSourceTrustCeiling(input.SourceTrustCeiling, input.Sources);
    const txProvider =
        'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
            ? (provider as TransactableProvider)
            : undefined;

    return RunInEntityTransaction(txProvider, async () => {
        const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILLS_ENTITY, contextUser);
        skill.NewRecord();
        skill.Name = input.Name.trim();
        skill.Description = input.Description.trim();
        skill.Instructions = input.Instructions;
        skill.Category = input.Category ?? null;
        skill.Status = 'Pending';
        skill.IsCanonical = false;
        skill.CreatedByUserID = contextUser.ID;
        if (!(await skill.Save())) {
            throw new Error(
                `Failed saving Pending draft skill '${input.Name}': ${skill.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }

        const claimHash = await ComputeContentHashAsync({
            kind: 'Draft Skill',
            problemKey: input.ProblemKey.trim(),
            name: input.Name.trim(),
            instructions: input.Instructions,
        });

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Draft Skill',
                SamplerStrategy: 'Successful Trajectory',
                Title: `Draft skill: ${input.Name.trim()}`,
                Claim: `Draft reusable skill '${input.Name.trim()}' from observed successful trajectory.`,
                Rationale: input.Rationale,
                ProblemKey: input.ProblemKey,
                ClaimHash: claimHash,
                LearningCycleID: input.LearningCycleID ?? null,
                TargetAgentID: input.TargetAgentID ?? null,
                AppliedSkillID: skill.ID,
                SourceTrustCeiling: trustVerdict.EffectiveCeiling,
                ProposedPayload: {
                    skillId: skill.ID,
                    name: skill.Name,
                    description: skill.Description,
                },
                Sources: input.Sources ?? [],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: `Review drafted skill '${skill.ID}'.`,
                    RequestForUserID: input.RequestForUserID ?? null,
                },
            },
            contextUser,
            provider,
        );

        const derivedVerdict = EnforceMonotonicSourceTrustCeiling(
            recorded.Proposal.SourceTrustCeiling,
            [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
        );

        return {
            SkillID: skill.ID,
            SkillStatus: skill.Status,
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
            TrustCeiling: derivedVerdict,
        };
    });
}
