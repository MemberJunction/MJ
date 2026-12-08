/**
 * @fileoverview Authoritative entity-server verifier for Slice 5.3 automatic promotion
 * (`GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` / `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION`),
 * shared by `MJGraphConceptEntityServer` and `MJGraphEdgeEntityServer` (Findings 587, 588, 590, 593, 646, 663, 669).
 *
 * Enforces D30 (`!== 'Review'`, Frozen Test #9), D32 hard floors (Frozen Test #11), D61 source
 * rules, A36 acting-user `Use` permission, A43 target status (`Proposed`/`Draft` only), strict
 * `frame.userId === parsedToken.ActingUserID` binding (no Owner bypass; Finding 663), and 1:1
 * proposal binding strictly from stored DB facts at the entity-server write boundary.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    CompositeKey,
    IMetadataProvider,
    LogError,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    ValidationErrorInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    AssertUnbackedTaxonomyProposalTargetAllowed,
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
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

/** Resolved Slice 5.3 auto-approval scope carrying mode, bound `operationToken`, and `frame.userId` (Findings 587, 588, 646, 663). */
export interface GraphProposalAutoApprovalScope {
    readonly Mode: CanonNonHumanApprovalMode;
    readonly OperationToken: string;
    readonly FrameUserID: string | null;
}

/**
 * Resolves an active Slice 5.3 non-human proposal approval scope for a graph concept/edge.
 * Does NOT pre-filter by `entity.ContextCurrentUser` so `CanonPromotionRouter` can bind
 * `frame.userId = actingUser.ID` while executing DB writes as the system user; `VerifyAutoApprovalInEntityServerAsync`
 * strictly enforces `frame.userId === parsedToken.ActingUserID` AND `entityContextUser in {frame.userId, systemUser}`
 * (Findings 587, 588, 646 & 663).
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
    const match = (op: string): { readonly token: string; readonly frameUserId: string | null } | null => {
        const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame([op], entityName);
        if (!frame || frame.source !== 'ServerEngine' || frame.operationToken == null) {
            return null;
        }
        // Finding 588: still resolve the scope for unsaved (!isSaved) records so VerifyAutoApprovalInEntityServerAsync
        // ALWAYS runs and unconditionally refuses creating new concepts/edges inside an auto-approval scope.
        if (!isSaved) {
            return { token: frame.operationToken, frameUserId: frame.userId ?? null };
        }
        return recordId?.trim() && frame.targetRecordId != null && UUIDsEqual(frame.targetRecordId, recordId)
            ? { token: frame.operationToken, frameUserId: frame.userId ?? null }
            : null;
    };
    const aiMatch = match(GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION);
    if (aiMatch) {
        return { Mode: 'AI Reviewer', OperationToken: aiMatch.token, FrameUserID: aiMatch.frameUserId };
    }
    const policyMatch = match(GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION);
    if (policyMatch) {
        return { Mode: 'Policy', OperationToken: policyMatch.token, FrameUserID: policyMatch.frameUserId };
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
    /** Optional `ContextCurrentUser.ID` on the entity being saved; verified against `{frameUserId, systemUser.ID}` (Finding 663). */
    readonly EntityContextUserID?: string | null;
}

function failAutoApproval(message: string, statusValue: unknown): ValidationErrorInfo {
    return new ValidationErrorInfo('Status', message, statusValue, ValidationErrorType.Failure);
}

async function resolveActingUserForUseCheck(
    actingUserId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UserInfo | null> {
    const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, actingUserId));
    if (cached) {
        return cached.IsActive === false ? null : cached;
    }
    if (typeof provider.CurrentUser?.ID === 'string' && UUIDsEqual(provider.CurrentUser.ID, actingUserId)) {
        return provider.CurrentUser.IsActive === false ? null : provider.CurrentUser;
    }
    if (typeof (provider as { RunView?: unknown }).RunView !== 'function' || !provider.EntityByName?.('MJ: Users')) {
        LogError(`canonAutoPromotionServerGuard: cannot resolve user '${actingUserId}' because MJ: Users metadata/RunView is unavailable.`);
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const safeId = EscapeSQLString(actingUserId.trim());
    const userRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'FirstName' | 'LastName' | 'Type' | 'IsActive'>>(
        {
            EntityName: 'MJ: Users',
            Fields: ['ID', 'Name', 'Email', 'FirstName', 'LastName', 'Type', 'IsActive'],
            ExtraFilter: `[ID] = '${safeId}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!userRes.Success) {
        LogError(`canonAutoPromotionServerGuard: failed reading MJ: Users for '${actingUserId}': ${userRes.ErrorMessage ?? 'unknown error'}`);
        return null;
    }
    const row = userRes.Results?.[0];
    if (!row?.ID || row.IsActive === false) {
        return null;
    }
    const userRoles: UserRoleInfo[] = [];
    if (provider.EntityByName?.('MJ: User Roles')) {
        const rolesRes = await rv.RunView<Pick<MJUserRoleEntity, 'UserID' | 'RoleID' | 'Role'>>(
            {
                EntityName: 'MJ: User Roles',
                Fields: ['UserID', 'RoleID', 'Role'],
                ExtraFilter: `[UserID] = '${safeId}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        // Finding 663: NEVER swallow a failed roles read — log and fail closed!
        if (!rolesRes.Success) {
            LogError(`canonAutoPromotionServerGuard: failed reading MJ: User Roles for '${actingUserId}': ${rolesRes.ErrorMessage ?? 'unknown error'}`);
            return null;
        }
        for (const r of rolesRes.Results ?? []) {
            userRoles.push(new UserRoleInfo({ UserID: r.UserID, RoleID: r.RoleID, Role: r.Role ?? '' }));
        }
    }
    return new UserInfo(provider, {
        ID: row.ID,
        Name: row.Name,
        Email: row.Email,
        FirstName: row.FirstName ?? undefined,
        LastName: row.LastName ?? undefined,
        Type: row.Type,
        IsActive: row.IsActive,
        UserRoles: userRoles,
    });
}

/**
 * Finding 646 & 663: enforces THREE non-vacuous user-binding invariants:
 * 1. `frame.userId` MUST be present and MUST strictly equal `parsedToken.ActingUserID` (NO Owner bypass).
 * 2. When `target.EntityContextUserID` is supplied, the saving entity's context user MUST be either
 *    the bound `frame.userId` or the resolved server `systemUser`.
 * 3. The bound acting user MUST resolve cleanly (failed `MJ: Users`/`MJ: User Roles` reads fail closed)
 *    and MUST hold `Use` permission on `target.GraphID`.
 */
async function verifyAutoApprovalUsersAndUseAsync(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
    actingUserId: string,
    frameUserId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly actingUser: UserInfo | null; readonly error: ValidationErrorInfo | null }> {
    const effectiveFrameUserId = frameUserId?.trim() || null;
    if (!effectiveFrameUserId) {
        return {
            actingUser: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: server operation frame must specify userId matching the acting user (Finding 663).`,
                target.NextStatus,
            ),
        };
    }
    if (!UUIDsEqual(effectiveFrameUserId, actingUserId)) {
        return {
            actingUser: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: frame user '${effectiveFrameUserId}' does not match token acting user '${actingUserId}' (Finding 663).`,
                target.NextStatus,
            ),
        };
    }
    const entityUserId = target.EntityContextUserID?.trim() || null;
    if (entityUserId && !UUIDsEqual(entityUserId, effectiveFrameUserId) && !UUIDsEqual(entityUserId, readUser.ID)) {
        return {
            actingUser: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: saving entity context user '${entityUserId}' does not match frame user '${effectiveFrameUserId}' or system user (Finding 663).`,
                target.NextStatus,
            ),
        };
    }
    const actingUser = await resolveActingUserForUseCheck(actingUserId, readUser, provider);
    if (!actingUser) {
        return {
            actingUser: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: acting user '${actingUserId}' could not be resolved for graph Use authorization (A36 / Finding 663).`,
                target.NextStatus,
            ),
        };
    }
    const canUse = await GraphEngine.Instance.CanUserUseGraph(actingUser, target.GraphID!, provider);
    if (!canUse) {
        return {
            actingUser: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: acting user '${actingUser.Name || actingUser.ID}' lacks Use permission on graph '${target.GraphID}' (A36).`,
                target.NextStatus,
            ),
        };
    }
    return { actingUser, error: null };
}

function validateTargetPreconditions(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
): ValidationErrorInfo | null {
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
    return null;
}

async function loadAndVerifyBoundProposalAsync(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
    proposalId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly proposal: MJAIAgentLearningCycleProposalEntity | null; readonly error: ValidationErrorInfo | null }> {
    const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, readUser);
    if (!(await proposal.InnerLoad(CompositeKey.FromID(proposalId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        return {
            proposal: null,
            error: failAutoApproval(`Automatic ${autoMode} promotion refused: bound proposal '${proposalId}' was not found.`, target.NextStatus),
        };
    }
    if (proposal.Status !== 'Awaiting Approval') {
        return {
            proposal: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: bound proposal '${proposal.ID}' has stored status '${proposal.Status}', expected 'Awaiting Approval'.`,
                target.NextStatus,
            ),
        };
    }
    const boundTargetId = target.Kind === 'Concept' ? proposal.AppliedGraphConceptID : proposal.AppliedGraphEdgeID;
    if (!boundTargetId || !UUIDsEqual(boundTargetId, target.ID!)) {
        return {
            proposal: null,
            error: failAutoApproval(
                `Automatic ${autoMode} promotion refused: proposal '${proposal.ID}' does not target ${target.Kind.toLowerCase()} '${target.ID}'.`,
                target.NextStatus,
            ),
        };
    }
    return { proposal, error: null };
}

async function verifyD30D32D61PolicyInServerAsync(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
    proposal: MJAIAgentLearningCycleProposalEntity,
    actingUser: UserInfo,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ValidationErrorInfo | null> {
    const facts = await ResolveAuthoritativeProposalFacts(
        {
            ProposalID: proposal.ID,
            ProposalType: proposal.ProposalType,
            GraphID: target.GraphID,
            SamplerStrategy: proposal.SamplerStrategy,
            AppliedGraphConceptID: proposal.AppliedGraphConceptID,
            AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
            ProposedPayload: proposal.ProposedPayload,
            ProposerUserID: proposal.UserID,
        },
        provider,
    );
    if (!facts.GraphID || !UUIDsEqual(facts.GraphID, target.GraphID!)) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion refused: proposal '${proposal.ID}' authoritative graph '${facts.GraphID ?? 'none'}' does not match target graph '${target.GraphID}'.`,
            target.NextStatus,
        );
    }

    const d32 = EvaluateD32AutoApprovalBlock({
        ProposalType: proposal.ProposalType,
        ConceptTypeName: facts.ConceptTypeName,
        ContradictsApproved: facts.ContradictsApproved,
        SupersedesApproved: facts.SupersedesApproved,
        EdgeTypeName: facts.TargetEdgeTypeName,
        EdgeTouchesApprovedConcept: facts.TargetEdgeTouchesApprovedConcept,
        SourceTrustCeiling: facts.DerivedSourceTrustCeiling,
        ExternalAudienceGraph: facts.ExternalAudienceGraph,
        AllowAutoApprovalForExternalAudience: facts.AllowAutoApprovalForExternalAudience,
    });
    if (d32.Blocked) {
        return failAutoApproval(
            `Automatic ${autoMode} promotion blocked at entity server by D32 hard floor: ${d32.Reasons.join(' ')}`,
            target.NextStatus,
        );
    }

    const mode = await ResolveGraphDecisionClassMode(
        target.GraphID!,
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
        DistinctUserCount: facts.DerivedDistinctUserCount,
        SamplerStrategy: proposal.SamplerStrategy,
        SourceTrustCeiling: facts.DerivedSourceTrustCeiling,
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
    if (target.NextStatus === 'Approved') {
        try {
            // Findings 1354 & 1355: non-human Policy / AI Reviewer promotion NEVER counts as a second
            // human ratifier and MUST pass strict taxonomy backing readable by actingUser.
            await AssertUnbackedTaxonomyProposalTargetAllowed(
                {
                    Proposal: {
                        ID: proposal.ID,
                        UserID: proposal.UserID,
                        SamplerStrategy: proposal.SamplerStrategy,
                        AppliedGraphConceptID: target.Kind === 'Concept' ? target.ID! : null,
                        AppliedGraphEdgeID: target.Kind === 'Edge' ? target.ID! : null,
                    },
                    Facts: facts,
                    ActingUser: null,
                    DocumentReaderUser: actingUser,
                    ForceTargetCheck: true,
                },
                provider,
            );
        } catch (err: unknown) {
            return failAutoApproval(err instanceof Error ? err.message : String(err), target.NextStatus);
        }
    }
    return null;
}

/**
 * Verifies every D30, D32, D61, A36, A43, and `frame.userId` binding invariant directly against
 * stored database facts before permitting a non-human proposal auto-approval transition on
 * `MJ: Graph Concepts` or `MJ: Graph Edges` (Findings 587, 588, 590, 593, 646, 663, 669).
 */
export async function VerifyAutoApprovalInEntityServerAsync(
    target: EntityServerAutoApprovalTarget,
    autoMode: CanonNonHumanApprovalMode,
    operationToken: string | null | undefined,
    provider: IMetadataProvider,
    frameUserId?: string | null,
): Promise<ValidationErrorInfo | null> {
    const preErr = validateTargetPreconditions(target, autoMode);
    if (preErr) {
        return preErr;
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
        const { proposal, error: propErr } = await loadAndVerifyBoundProposalAsync(
            target,
            autoMode,
            parsedToken.ProposalID,
            readUser,
            provider,
        );
        if (propErr || !proposal) {
            return propErr;
        }
        const { actingUser, error: useErr } = await verifyAutoApprovalUsersAndUseAsync(
            target,
            autoMode,
            parsedToken.ActingUserID,
            frameUserId,
            readUser,
            provider,
        );
        if (useErr || !actingUser) {
            return useErr;
        }
        return await verifyD30D32D61PolicyInServerAsync(target, autoMode, proposal, actingUser, readUser, provider);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`VerifyAutoApprovalInEntityServerAsync failed closed for ${target.Kind} '${target.ID}': ${msg}`);
        return failAutoApproval(`Automatic ${autoMode} promotion failed closed at entity server: ${msg}`, target.NextStatus);
    }
}
