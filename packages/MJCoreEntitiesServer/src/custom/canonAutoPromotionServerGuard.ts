/**
 * @fileoverview Authoritative entity-server verifier for Slice 5.3 automatic promotion
 * (`GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` / `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION`),
 * shared by `MJGraphConceptEntityServer` and `MJGraphEdgeEntityServer` (Findings 587, 588, 590, 593).
 *
 * Enforces D30 (`!== 'Review'`, Frozen Test #9), D32 hard floors (Frozen Test #11), D61 source
 * rules, A36 acting-user `Use` permission, A43 target status (`Proposed`/`Draft` only), and
 * 1:1 proposal binding strictly from stored DB facts at the entity-server write boundary —
 * never trusting whoever opened the operation frame.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    CompositeKey,
    IMetadataProvider,
    LogError,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    EvaluateD32AutoApprovalBlock,
    EvaluatePromotionRoute,
    GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION,
    GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION,
    GraphEngine,
    ParseAutoPromotionOperationToken,
    PROPOSAL_LEDGER_ENTITY,
    ResolveAuthoritativeProposalFacts,
    ResolveGraphDecisionClassMode,
    ResolveSystemReadUserOrThrow,
    type CanonNonHumanApprovalMode,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

/** Resolved Slice 5.3 auto-approval scope carrying both mode and bound `operationToken` (Findings 587 & 588). */
export interface GraphProposalAutoApprovalScope {
    readonly Mode: CanonNonHumanApprovalMode;
    readonly OperationToken: string;
}

/**
 * Resolves an active Slice 5.3 non-human proposal approval scope for a SAVED graph concept/edge
 * matching `targetRecordId` and carrying a non-empty `operationToken` (Findings 587 & 588).
 */
export function ResolveProposalAutoApprovalScope(
    entityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges',
    recordId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): GraphProposalAutoApprovalScope | null {
    if (!user) {
        return null;
    }
    const match = (op: string): string | null => {
        const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame([op], entityName, user);
        if (!frame || frame.source !== 'ServerEngine' || frame.operationToken == null) {
            return null;
        }
        // Finding 588: still resolve the scope for unsaved (!isSaved) records so VerifyAutoApprovalInEntityServerAsync
        // ALWAYS runs and unconditionally refuses creating new concepts/edges inside an auto-approval scope (even for Owners/Developers).
        if (!isSaved) {
            return frame.operationToken;
        }
        return recordId?.trim() && frame.targetRecordId != null && UUIDsEqual(frame.targetRecordId, recordId)
            ? frame.operationToken
            : null;
    };
    const aiToken = match(GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION);
    if (aiToken) {
        return { Mode: 'AI Reviewer', OperationToken: aiToken };
    }
    const policyToken = match(GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION);
    if (policyToken) {
        return { Mode: 'Policy', OperationToken: policyToken };
    }
    return null;
}

const EDITABLE_CONCEPT_STATUSES: ReadonlySet<MJGraphConceptEntity['Status']> = new Set(['Proposed', 'Draft']);

export interface EntityServerAutoApprovalTarget {
    readonly Kind: 'Concept' | 'Edge';
    readonly ID: string | null | undefined;
    readonly GraphID: string | null | undefined;
    readonly GraphIDChanged: boolean;
    readonly IsSaved: boolean;
    readonly PreviousStatus: MJGraphConceptEntity['Status'] | MJGraphEdgeEntity['Status'] | null;
    readonly NextStatus: MJGraphConceptEntity['Status'] | MJGraphEdgeEntity['Status'] | null | undefined;
}

function failAutoApproval(message: string, statusValue: unknown): ValidationErrorInfo {
    return new ValidationErrorInfo('Status', message, statusValue, ValidationErrorType.Failure);
}

async function resolveActingUserForUseCheck(actingUserId: string, provider: IMetadataProvider): Promise<UserInfo | null> {
    const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, actingUserId));
    if (cached) {
        return cached;
    }
    if (typeof provider.CurrentUser?.ID === 'string' && UUIDsEqual(provider.CurrentUser.ID, actingUserId)) {
        return provider.CurrentUser;
    }
    return null;
}

/**
 * Verifies every D30, D32, D61, A36, and A43 invariant directly against stored database facts
 * before permitting a non-human proposal auto-approval transition on `MJ: Graph Concepts` or
 * `MJ: Graph Edges` (Findings 587, 588, 590, 593).
 */
export async function VerifyAutoApprovalInEntityServerAsync(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
    operationToken: string | null | undefined,
    provider: IMetadataProvider,
): Promise<ValidationErrorInfo | null> {
    // Finding 588: promotion NEVER creates new records; refuse unsaved rows unconditionally.
    if (!target.IsSaved || !target.ID?.trim()) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion cannot create new ${target.Kind.toLowerCase()} records (Finding 588).`,
            target.NextStatus,
        );
    }
    if (target.GraphIDChanged || !target.GraphID?.trim()) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion requires an unchanged, non-empty GraphID on target ${target.Kind.toLowerCase()} '${target.ID}'.`,
            target.NextStatus,
        );
    }
    // A43 / Finding 590: only unapproved Draft/Proposed targets may be auto-promoted (never Deprecated/Rejected).
    const isValidStartStatus =
        target.Kind === 'Concept'
            ? target.PreviousStatus != null && EDITABLE_CONCEPT_STATUSES.has(target.PreviousStatus as MJGraphConceptEntity['Status'])
            : target.PreviousStatus === 'Proposed';
    if (!isValidStartStatus) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion refused: stored ${target.Kind.toLowerCase()} status is '${target.PreviousStatus ?? 'unknown'}' (only editable unapproved targets may be promoted; A43).`,
            target.NextStatus,
        );
    }

    const parsedToken = ParseAutoPromotionOperationToken(operationToken);
    if (!parsedToken) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion requires an operationToken binding the exact ProposalID and acting UserID (Finding 587).`,
            target.NextStatus,
        );
    }

    try {
        const readUser = await ResolveSystemReadUserOrThrow(provider);
        const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, readUser);
        if (!(await proposal.InnerLoad(CompositeKey.FromID(parsedToken.ProposalID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: bound proposal '${parsedToken.ProposalID}' was not found.`,
                target.NextStatus,
            );
        }
        if (proposal.Status !== 'Awaiting Approval') {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: bound proposal '${proposal.ID}' has stored status '${proposal.Status}', expected 'Awaiting Approval'.`,
                target.NextStatus,
            );
        }
        const boundTargetId = target.Kind === 'Concept' ? proposal.AppliedGraphConceptID : proposal.AppliedGraphEdgeID;
        if (!boundTargetId || !UUIDsEqual(boundTargetId, target.ID)) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: proposal '${proposal.ID}' does not target ${target.Kind.toLowerCase()} '${target.ID}'.`,
                target.NextStatus,
            );
        }

        // A36: verify the acting user holds Use permission on the target graph.
        const actingUser = await resolveActingUserForUseCheck(parsedToken.ActingUserID, provider);
        if (!actingUser) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: acting user '${parsedToken.ActingUserID}' could not be resolved for graph Use authorization (A36).`,
                target.NextStatus,
            );
        }
        const canUse = await GraphEngine.Instance.CanUserUseGraph(actingUser, target.GraphID, provider);
        if (!canUse) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: acting user '${actingUser.Name || actingUser.ID}' lacks Use permission on graph '${target.GraphID}' (A36).`,
                target.NextStatus,
            );
        }

        // Findings 587, 591, 593: resolve ALL D30, D32, and D61 facts directly from stored DB rows.
        const facts = await ResolveAuthoritativeProposalFacts(
            {
                ProposalID: proposal.ID,
                ProposalType: proposal.ProposalType,
                GraphID: target.GraphID,
                SourceTrustCeiling: proposal.SourceTrustCeiling,
                AppliedGraphConceptID: proposal.AppliedGraphConceptID,
                AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
                ProposedPayload: proposal.ProposedPayload,
                DistinctUserCount: proposal.DistinctUserCount,
            },
            provider,
        );
        if (!facts.GraphID || !UUIDsEqual(facts.GraphID, target.GraphID)) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: proposal '${proposal.ID}' authoritative graph '${facts.GraphID ?? 'none'}' does not match target graph '${target.GraphID}'.`,
                target.NextStatus,
            );
        }

        // D32 hard floor (Frozen Test #11)
        const d32 = EvaluateD32AutoApprovalBlock({
            ProposalType: proposal.ProposalType,
            ConceptTypeName: facts.ConceptTypeName,
            ContradictsApproved: facts.ContradictsApproved,
            SupersedesApproved: facts.SupersedesApproved,
            EdgeTypeName: facts.TargetEdgeTypeName,
            EdgeTouchesApprovedConcept: facts.TargetEdgeTouchesApprovedConcept,
            SourceTrustCeiling: proposal.SourceTrustCeiling,
            ExternalAudienceGraph: facts.ExternalAudienceGraph,
            AllowAutoApprovalForExternalAudience: facts.AllowAutoApprovalForExternalAudience,
        });
        if (d32.Blocked) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion blocked at entity server by D32 hard floor: ${d32.Reasons.join(' ')}`,
                target.NextStatus,
            );
        }

        // D30 decision class lookup (Frozen Test #9)
        const mode = await ResolveGraphDecisionClassMode(
            target.GraphID,
            proposal.ProposalType,
            facts.ConceptTypeName,
            readUser,
            provider,
        );
        const route = EvaluatePromotionRoute({
            ProposalType: proposal.ProposalType,
            ConceptTypeName: facts.ConceptTypeName,
            DecisionClassMode: mode,
            SourceKind: facts.SourceKind,
            SourceApproverUserID: facts.SourceApproverUserID,
            SourceApproverRoleID: facts.SourceApproverRoleID,
            HasDocumentSource: facts.HasDocumentSource,
            DistinctUserCount: proposal.DistinctUserCount,
            SourceTrustCeiling: proposal.SourceTrustCeiling,
            ContradictsApproved: facts.ContradictsApproved,
            SupersedesApproved: facts.SupersedesApproved,
            EdgeTypeName: facts.TargetEdgeTypeName,
            EdgeTouchesApprovedConcept: facts.TargetEdgeTouchesApprovedConcept,
            ExternalAudienceGraph: facts.ExternalAudienceGraph,
            AllowAutoApprovalForExternalAudience: facts.AllowAutoApprovalForExternalAudience,
            ProposingModelID: proposal.ProposingModelID,
            AIReviewerModelID: proposal.AIReviewerModelID,
            AIReviewerDecision: proposal.AIReviewerDecision,
            PreferredNonHumanApprovalMode: autoMode,
        });
        if (!route.CanAutoPromote) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused at entity server: ${route.Reasons.join(' ')}`,
                target.NextStatus,
            );
        }
        if (target.NextStatus !== route.TargetStatus) {
            return failAutoApproval(
                `Automatic ${autoMode} promotion refused: target status '${target.NextStatus ?? ''}' does not match routed status '${route.TargetStatus}'.`,
                target.NextStatus,
            );
        }
        return null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`VerifyAutoApprovalInEntityServerAsync failed closed for ${target.Kind} '${target.ID}': ${msg}`);
        return failAutoApproval(`Automatic ${autoMode} promotion failed closed at entity server: ${msg}`, target.NextStatus);
    }
}
