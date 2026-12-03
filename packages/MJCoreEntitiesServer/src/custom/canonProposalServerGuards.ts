/**
 * @fileoverview Server-only field guards and automatic D29 scoring/rescoring helpers for
 * `MJAIAgentLearningCycleProposalEntityServer` (Findings 589, 622, 623, 624, 632).
 *
 * Extracted into a companion module so `MJAIAgentLearningCycleProposalEntityServer.server.ts`
 * remains strictly under 1,000 lines while enforcing:
 * - Server-only write authority on all 14+ router/reviewer/scoring/settlement columns (`589`).
 * - Automatic server-side D29 scoring on every create outside `RecordCanonProposal` (`622`).
 * - Automatic server-side D29 rescoring on Draft edits and Draft -> Awaiting Approval submission (`623`).
 * - Refusal of payload-only concept targets for concept-mutating proposal types (`624`).
 * - Strict `source === 'ServerEngine'` and user binding on authority frames (`632`).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    IMetadataProvider,
    LogError,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET,
    ResolveCanonProposalScoringInput,
    StampProposalImpactAndConfidence,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { LEARNING_CYCLE_PROPOSALS_ENTITY } from './CanonProposalAndContextReadSecurityHooks';

/** D29 scoring columns writable ONLY inside `GRAPH_PROPOSAL_SCORE_STAMP_OPERATION` or entity-server auto-scoring. */
export const PROPOSAL_SCORE_SERVER_ONLY_FIELDS = [
    'ImpactLevel',
    'ImpactInputs',
    'ConfidenceScore',
    'ConfidenceInputs',
] as const;

/** Ledger metadata columns set by `RecordCanonProposal` / server engines (Finding 589). */
export const PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS = [
    'ProposingModelID',
    'SourceTrustCeiling',
    'DistinctUserCount',
] as const;

/** AI Reviewer columns writable ONLY inside `GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION` (Finding 589). */
export const PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS = [
    'AIReviewerDecision',
    'AIReviewerModelID',
    'AIReviewerRationale',
    'AIReviewerConfidence',
    'AIReviewedAt',
    'ReviewBrief',
] as const;

/** Settlement/promotion columns writable ONLY inside settlement / score / overrule scopes (Finding 589). */
export const PROPOSAL_SETTLEMENT_SERVER_ONLY_FIELDS = [
    'ReviewByDate',
    'PromotionRoute',
    'HumanOverruleReason',
] as const;

/** Complete list of all server-computed proposal columns guarded against direct client writes (Finding 589). */
export const ALL_PROPOSAL_SERVER_ONLY_FIELDS = [
    ...PROPOSAL_SCORE_SERVER_ONLY_FIELDS,
    ...PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS,
    ...PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS,
    ...PROPOSAL_SETTLEMENT_SERVER_ONLY_FIELDS,
] as const;

/** Fields whose change on a `Draft` proposal triggers automatic server-side D29 rescoring (Finding 623). */
export const PROPOSAL_SCORE_RELEVANT_DRAFT_FIELDS = [
    'ProposalType',
    'AppliedGraphConceptID',
    'AppliedGraphEdgeID',
    'ProposedPayload',
    'SourceTrustCeiling',
    'PrimaryScopeEntityID',
    'PrimaryScopeRecordID',
    'DistinctUserCount',
] as const;

const AI_REVIEWER_FIELD_SET: ReadonlySet<string> = new Set(PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS);
const OVERRULE_FIELD_SET: ReadonlySet<string> = new Set(['HumanOverruleReason']);

export interface ServerScoredProposalSnapshot {
    readonly ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly ImpactInputs: string | null;
    readonly ConfidenceScore: number | null;
    readonly ConfidenceInputs: string | null;
}

/**
 * True only inside {@link GRAPH_PROPOSAL_SCORE_STAMP_OPERATION} (`source === 'ServerEngine'`,
 * bound to `user` when provided, and bound to exact `targetRecordId === proposalId` on updates;
 * Findings 589 & 632). On create, `proposalId` is omitted because the row does not exist yet.
 */
export function IsInProposalScoreStampScope(
    proposalId?: string | null,
    user?: UserInfo | null,
): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_SCORE_STAMP_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    if (!frame || frame.source !== 'ServerEngine') {
        return false;
    }
    if (proposalId != null) {
        return Boolean(frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
    }
    return true;
}

/**
 * True only inside {@link GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION} (`source === 'ServerEngine'`,
 * exact `targetRecordId === proposalId`, Finding 589).
 */
export function IsInProposalAIReviewStampScope(
    proposalId: string | null | undefined,
    user?: UserInfo | null,
): boolean {
    if (!proposalId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine' && frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

/**
 * True only inside {@link GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION} (`source === 'ServerEngine'`,
 * exact `targetRecordId === proposalId`, Finding 589).
 */
export function IsInProposalOverruleStampScope(
    proposalId: string | null | undefined,
    user?: UserInfo | null,
): boolean {
    if (!proposalId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine' && frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

function matchesLastServerScoredSnapshot(
    entity: MJAIAgentLearningCycleProposalEntity,
    snapshot: ServerScoredProposalSnapshot | null,
): boolean {
    if (!snapshot) {
        return false;
    }
    return (
        (entity.ImpactLevel ?? null) === (snapshot.ImpactLevel ?? null) &&
        (entity.ImpactInputs ?? null) === (snapshot.ImpactInputs ?? null) &&
        (entity.ConfidenceScore == null ? null : Number(entity.ConfidenceScore)) ===
            (snapshot.ConfidenceScore == null ? null : Number(snapshot.ConfidenceScore)) &&
        (entity.ConfidenceInputs ?? null) === (snapshot.ConfidenceInputs ?? null)
    );
}

/** Refuses transaction-variable bindings on any server-only proposal field (Finding 589). */
export function CheckServerOnlyProposalTxVars(entity: MJAIAgentLearningCycleProposalEntity): ValidationErrorInfo | null {
    if (IsSetByTransactionVariable(entity, [...ALL_PROPOSAL_SERVER_ONLY_FIELDS])) {
        return new ValidationErrorInfo(
            'ImpactLevel',
            'Server-computed scoring, AI reviewer, trust, and routing fields on MJ: AI Agent Learning Cycle Proposals cannot be bound via transaction variables.',
            entity.ImpactLevel,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

/** Enforces Finding 624: concept-mutating proposals must supply relational `AppliedGraphConceptID`. */
export function CheckRequiredRelationalConceptTarget(
    entity: MJAIAgentLearningCycleProposalEntity,
): ValidationErrorInfo | null {
    if (
        entity.ProposalType &&
        PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET.has(entity.ProposalType) &&
        !entity.AppliedGraphConceptID?.trim()
    ) {
        return new ValidationErrorInfo(
            'AppliedGraphConceptID',
            `ProposalType "${entity.ProposalType}" requires relational AppliedGraphConceptID; payload-only conceptId targets are refused (Finding 624).`,
            entity.AppliedGraphConceptID,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

/**
 * Validates create-time server-only columns on `MJ: AI Agent Learning Cycle Proposals` (Finding 589).
 * Clients may NEVER populate score, AI reviewer, or settlement columns on create; only
 * `GRAPH_PROPOSAL_SCORE_STAMP_OPERATION` (`RecordCanonProposal`) may write initial score/metadata columns.
 */
export function ValidateCreateServerOnlyProposalFields(
    entity: MJAIAgentLearningCycleProposalEntity,
    lastScoredSnapshot: ServerScoredProposalSnapshot | null,
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];
    const inScoreScope = IsInProposalScoreStampScope(null, entity.ContextCurrentUser);
    const alreadyServerScored = matchesLastServerScoredSnapshot(entity, lastScoredSnapshot);

    // AI Reviewer and settlement-only columns can NEVER be populated on create by any caller.
    for (const fieldName of [...PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS, 'ReviewByDate', 'HumanOverruleReason'] as const) {
        const field = entity.GetFieldByName(fieldName);
        if (field && field.Value != null) {
            errors.push(
                new ValidationErrorInfo(
                    fieldName,
                    `Field "${fieldName}" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be set on create.`,
                    field.Value,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    if (!inScoreScope) {
        // Score fields are refused on create unless stamped by this entity server's own auto-scoring pass.
        if (!alreadyServerScored) {
            for (const fieldName of PROPOSAL_SCORE_SERVER_ONLY_FIELDS) {
                const field = entity.GetFieldByName(fieldName);
                if (field && field.Value != null) {
                    errors.push(
                        new ValidationErrorInfo(
                            fieldName,
                            `Field "${fieldName}" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be written directly by clients.`,
                            field.Value,
                            ValidationErrorType.Failure,
                        ),
                    );
                }
            }
        }
        // Ledger metadata & PromotionRoute set on create outside RecordCanonProposal are refused if client-supplied
        // (note: DB default 'Untrusted External' for SourceTrustCeiling / 1 for DistinctUserCount is allowed if not Dirty).
        for (const fieldName of [...PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS, 'PromotionRoute'] as const) {
            const field = entity.GetFieldByName(fieldName);
            if (field && field.Dirty && field.Value != null) {
                errors.push(
                    new ValidationErrorInfo(
                        fieldName,
                        `Field "${fieldName}" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be written directly by clients.`,
                        field.Value,
                        ValidationErrorType.Failure,
                    ),
                );
            }
        }
    }

    return errors;
}

/**
 * Validates update-time server-only columns on `MJ: AI Agent Learning Cycle Proposals` at ANY status
 * (Finding 589). Also returns whether this update is a pure server-scoped AI-review or overrule write.
 */
export function ValidateUpdateServerOnlyProposalFields(
    entity: MJAIAgentLearningCycleProposalEntity,
    inSettlement: boolean,
    lastScoredSnapshot: ServerScoredProposalSnapshot | null,
): {
    readonly Errors: ValidationErrorInfo[];
    readonly IsPureAuthorizedAIReviewUpdate: boolean;
    readonly IsPureAuthorizedOverruleUpdate: boolean;
} {
    const errors: ValidationErrorInfo[] = [];
    const inScoreScope = IsInProposalScoreStampScope(entity.ID, entity.ContextCurrentUser);
    const inAIReviewScope = IsInProposalAIReviewStampScope(entity.ID, entity.ContextCurrentUser);
    const inOverruleScope = IsInProposalOverruleStampScope(entity.ID, entity.ContextCurrentUser);
    const withdrawFrame = entity.ID
        ? ServerOperationScopeManager.Instance.GetActiveOperationFrame(
              [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
              LEARNING_CYCLE_PROPOSALS_ENTITY,
          )
        : undefined;
    const inWithdrawScope = Boolean(
        withdrawFrame && withdrawFrame.source === 'ServerEngine' && withdrawFrame.targetRecordId && UUIDsEqual(withdrawFrame.targetRecordId, entity.ID),
    );
    const matchesServerScore = matchesLastServerScoredSnapshot(entity, lastScoredSnapshot);

    const checkGroup = (fields: readonly string[], allowed: boolean): void => {
        for (const fieldName of fields) {
            const field = entity.GetFieldByName(fieldName);
            if (field?.Dirty && !allowed) {
                errors.push(
                    new ValidationErrorInfo(
                        fieldName,
                        `Field "${fieldName}" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be modified directly by clients.`,
                        field.Value,
                        ValidationErrorType.Failure,
                    ),
                );
            }
        }
    };

    checkGroup(PROPOSAL_SCORE_SERVER_ONLY_FIELDS, inScoreScope || matchesServerScore);
    checkGroup(PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS, inScoreScope);
    checkGroup(PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS, inAIReviewScope);
    checkGroup(['ReviewByDate', 'PromotionRoute'], inSettlement || inScoreScope);
    checkGroup(['HumanOverruleReason'], inSettlement || inOverruleScope || inWithdrawScope);

    const dirtyNames = entity.Fields.filter((f) => f.Dirty).map((f) => f.Name);
    const isPureAIReview =
        inAIReviewScope && dirtyNames.length > 0 && dirtyNames.every((n) => AI_REVIEWER_FIELD_SET.has(n));
    const isPureOverrule =
        inOverruleScope && dirtyNames.length > 0 && dirtyNames.every((n) => OVERRULE_FIELD_SET.has(n));

    return {
        Errors: errors,
        IsPureAuthorizedAIReviewUpdate: isPureAIReview,
        IsPureAuthorizedOverruleUpdate: isPureOverrule,
    };
}

/**
 * Computes and stamps authoritative D29 scoring columns onto `entity` on create (Finding 622) or
 * Draft mutation/submission (Finding 623), returning the snapshot for repeat-validation recognition.
 * Fails closed (returns a `ValidationErrorInfo`) if authoritative DB reads fail.
 */
export async function ComputeAndStampServerScoreAsync(
    entity: MJAIAgentLearningCycleProposalEntity,
    derivedGraphId: string | null,
    provider: IMetadataProvider | null,
): Promise<{ readonly Snapshot: ServerScoredProposalSnapshot | null; readonly Error: ValidationErrorInfo | null }> {
    if (!provider || !entity.ContextCurrentUser || !entity.ProposalType) {
        return {
            Snapshot: null,
            Error: new ValidationErrorInfo(
                'ImpactLevel',
                'Cannot compute authoritative D29 proposal score without a metadata provider, user context, and ProposalType.',
                entity.ImpactLevel,
                ValidationErrorType.Failure,
            ),
        };
    }
    try {
        const effectiveTrustCeiling = entity.SourceTrustCeiling ?? 'Untrusted External';
        const { ScoringInput } = await ResolveCanonProposalScoringInput(
            {
                ProposalID: entity.IsSaved ? entity.ID : null,
                ProposalType: entity.ProposalType,
                GraphID: derivedGraphId,
                SourceTrustCeiling: effectiveTrustCeiling,
                AppliedGraphConceptID: entity.AppliedGraphConceptID ?? null,
                AppliedGraphEdgeID: entity.AppliedGraphEdgeID ?? null,
                ProposedPayload: entity.ProposedPayload ?? null,
                DistinctUserCount: entity.DistinctUserCount ?? (entity.ContextCurrentUser.ID ? 1 : 0),
                ReplayWinDelta: entity.ReplayWinDelta ?? null,
            },
            entity.ContextCurrentUser,
            provider,
        );
        StampProposalImpactAndConfidence(entity, ScoringInput);
        return {
            Snapshot: {
                ImpactLevel: entity.ImpactLevel,
                ImpactInputs: entity.ImpactInputs,
                ConfidenceScore: entity.ConfidenceScore,
                ConfidenceInputs: entity.ConfidenceInputs,
            },
            Error: null,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`MJAIAgentLearningCycleProposalEntityServer: server D29 scoring failed closed: ${msg}`);
        return {
            Snapshot: null,
            Error: new ValidationErrorInfo(
                'ImpactLevel',
                `Failed computing authoritative D29 proposal score: ${msg}`,
                entity.ImpactLevel,
                ValidationErrorType.Failure,
            ),
        };
    }
}
