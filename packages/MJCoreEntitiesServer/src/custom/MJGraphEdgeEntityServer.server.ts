import {
    EnforcePersonalGraphDirectLoadAsync,
    ValidatePersonalGraphEdgeBoundaryAsync,
} from './personalGraphAgentBindingGuard';
import {
    AuthorizationInfo,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
    RunInEntityTransaction,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    CanonicalizeUndirectedEdgeEndpoints,
    DetachProposalReferencesForGraphTarget,
    EvaluateAuthorizationChecks,
    EvaluateUnbackedTaxonomyImportRatificationRefusal,
    GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    GraphEngine,
    IsGraphDataProvider,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
    type GraphDataProvider,
} from '@memberjunction/core-entities';
import {
    FindDefineTransactionVariable,
    GetNonSystemUseTransactionVariables,
    HasResolvedUseTransactionVariable,
    IsSetByTransactionVariable,
    IsUnresolvedUseTransactionVariable,
} from './anonymousOwnershipKeyGuard';
import { CheckInitialPipelineProvenanceSource, IsInitialPipelineProvenanceEdge } from './graphInitialProvenanceCheck';
import {
    CheckGraphApproveAuthorization,
    CheckGraphUseAuthorization,
    CollectAffectedGraphIds,
    ResolveStoredGraphId,
} from './graphPermissionGuard';
import {
    ResolveProposalAutoApprovalScope,
    VerifyAutoApprovalInEntityServerAsync,
    type GraphProposalAutoApprovalScope,
} from './canonAutoPromotionServerGuard';
import {
    CheckGraphEdgeEndpointsExist,
    ComputeRejectedContradictionEdgeAttributesAsync,
    FindReviewStampChange,
    GRAPH_EDGE_FINGERPRINT_ATTRIBUTE_KEY,
    GRAPH_EDGE_REVIEW_ATTRIBUTE_KEYS,
    HasContradictionFingerprintAttributeChange,
    MAX_GRAPH_EDGE_RECORD_ID_LENGTH,
    ParseGraphEdgeAttributeObject,
    ValidateGraphEdgeInvariants,
    type GraphEdgeValidationInput,
    type ValidateGraphEdgeInvariantsOptions,
} from './graphEdgeValidationHelpers';
import {
    CheckRedactedGraphEdgeClientEditError,
    EnforceGraphEdgeContradictionDirectLoadVisibility,
    HydrateUnredactedGraphEdgeFieldsForSaveAsync,
    IsGraphEdgeRedactedOnLoad,
    ReapplyRestrictedContradictionEdgeRedaction,
} from './GraphEdgeContradictionReadSecurityHook';

export {
    CheckGraphEdgeEndpointsExist,
    FindReviewStampChange,
    GRAPH_EDGE_FINGERPRINT_ATTRIBUTE_KEY,
    GRAPH_EDGE_REVIEW_ATTRIBUTE_KEYS,
    HasContradictionFingerprintAttributeChange,
    MAX_GRAPH_EDGE_RECORD_ID_LENGTH,
    ValidateGraphEdgeInvariants,
    type GraphEdgeValidationInput,
    type ValidateGraphEdgeInvariantsOptions,
};

/** Named authorization required for every approval decision on `MJ: Graph Edges` (see {@link EvaluateGraphEdgeApproval}). */
export const GRAPH_APPROVE_EDGES_AUTHORIZATION = 'Graph: Approve Edges';

const GRAPH_EDGES_ENTITY_NAME = 'MJ: Graph Edges';

/**
 * Server-owned D42 approval stamp columns on `MJ: Graph Edges`.
 * Maintained exclusively by the server; any client-supplied value or modification is refused.
 */
export const EDGE_APPROVAL_STAMP_FIELDS = ['ApprovalMode', 'ApprovedByUserID', 'ApprovedAt'] as const;
export type EdgeApprovalStampField = (typeof EDGE_APPROVAL_STAMP_FIELDS)[number];

interface EdgeApprovalStampSnapshot {
    readonly ApprovalMode: MJGraphEdgeEntity['ApprovalMode'];
    readonly ApprovedByUserID: string | null;
    readonly ApprovedAtMs: number | null;
}

function isApprovedOrProvisionalEdgeStatus(status: MJGraphEdgeEntity['Status'] | null | undefined): boolean {
    return status === 'Approved' || status === 'Provisional';
}

function edgeDateToMillis(value: unknown): number | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

/**
 * Inputs to {@link EvaluateGraphEdgeApproval}: what is being saved, by whom, and the authorizations
 * the caller's provider holds.
 */
export interface GraphEdgeApprovalInput {
    /** `true` for an update of an existing row, `false` for a create. */
    readonly IsSaved: boolean;
    /** The `Origin` being saved. */
    readonly Origin: MJGraphEdgeEntity['Origin'] | null | undefined;
    /** The stored `Status` before this save (the field's `OldValue`); ignored for a create. */
    readonly PreviousStatus: MJGraphEdgeEntity['Status'] | null | undefined;
    /** The `Status` being saved. */
    readonly NextStatus: MJGraphEdgeEntity['Status'] | null | undefined;
    /**
     * `true` when an update changes what the edge connects or means: `GraphID`, `EdgeTypeID`, or any
     * `Source*` / `Target*` column. Re-pointing an approved edge approves a different edge.
     */
    readonly IdentityChanged: boolean;
    /**
     * `true` when an update changes what the edge says: `Description`, `Weight`, `Origin`, `Attributes`
     * or `Confidence`. Rewriting an approved edge's content approves content nobody reviewed.
     */
    readonly ContentChanged: boolean;
    /** `true` when `'Status'` or `'ID'` is targeted by a `'Use'` transaction variable (applied after `ValidateAsync`). */
    readonly StatusOrIdSetByVariable?: boolean;
    readonly User: UserInfo | undefined;
    readonly Authorizations: AuthorizationInfo[] | undefined;
    /**
     * `true` when the save runs inside the Content Pipeline's {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION}
     * server operation scope for this caller ({@link IsInGraphPipelineApprovalScope}).
     */
    readonly InPipelineApprovalScope: boolean;
    /** Non-human approval mode authorized by an active Slice 5.3 proposal promotion scope (`'Policy' | 'AI Reviewer'`). */
    readonly ProposalAutoApprovalMode?: 'Policy' | 'AI Reviewer' | null;
    /**
     * `true` when the save runs inside {@link GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION} bound to
     * this saved `Rejected` `Contradicts` edge (Decision A67 / Finding 1214).
     */
    readonly InContradictionSweepReopenScope?: boolean;
    /** Resolved edge type name (used to restrict {@link IsContradictionSweepReopenTransition} strictly to `'Contradicts'`). */
    readonly EdgeTypeName?: string | null;
}

/**
 * Result of {@link EvaluateGraphEdgeApproval}.
 */
export interface GraphEdgeApprovalVerdict {
    readonly Error: ValidationErrorInfo | null;
    /** `true` when the save is an approval decision that passed, so the reviewer is stamped. */
    readonly ShouldStampReview: boolean;
}

/**
 * True when saving these values is an approval decision that `Graph: Approve Edges` must authorize:
 * - creating an edge that does not start out `Proposed` or `Rejected`, whatever its `Origin`. A null `Status` counts:
 *   `spCreateGraphEdge` stores the column default, `Approved` (and `Provisional` is also governed);
 * - changing `Status` to `Approved`, `Provisional`, or `Rejected`, or away from `Approved`, `Provisional`, or `Rejected` (a review decision, or undoing one);
 * - changing what an `Approved` or `Provisional` edge connects (`IdentityChanged`) or says (`ContentChanged`).
 */
export function GraphEdgeSaveNeedsApproval(input: GraphEdgeApprovalInput): boolean {
    if (input.StatusOrIdSetByVariable) {
        return true;
    }
    if (!input.IsSaved) {
        return input.NextStatus !== 'Proposed' && input.NextStatus !== 'Rejected';
    }
    const statusChanged = input.PreviousStatus !== input.NextStatus;
    const isGovernedStatus = (status: MJGraphEdgeEntity['Status'] | null | undefined): boolean =>
        status === 'Approved' || status === 'Provisional' || status === 'Rejected';
    if (statusChanged && (isGovernedStatus(input.NextStatus) || isGovernedStatus(input.PreviousStatus))) {
        return true;
    }
    return (input.NextStatus === 'Approved' || input.NextStatus === 'Provisional') && (input.IdentityChanged || input.ContentChanged);
}

/**
 * True when this save is the Content Pipeline creating an `Inferred` edge its content source's
 * `GraphOverlay` policy approves: a create, `Origin = 'Inferred'`, `Status = 'Approved'`, inside the
 * {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION} scope. Nothing else (a `Declared` edge, a status
 * change, a re-pointed or edited edge) is covered by the pipeline's policy.
 */
export function IsPipelinePolicyApprovedCreate(input: GraphEdgeApprovalInput): boolean {
    return input.InPipelineApprovalScope && !input.IsSaved && input.Origin === 'Inferred' && input.NextStatus === 'Approved' && !input.StatusOrIdSetByVariable;
}

/** True when a Slice 5.3 proposal promotion scope promotes an unapproved edge to `Approved` or `Provisional` without editing identity/content (D42). */
export function IsProposalAutoApprovedEdgeTransition(input: GraphEdgeApprovalInput): boolean {
    return input.ProposalAutoApprovalMode != null && !input.StatusOrIdSetByVariable && isApprovedOrProvisionalEdgeStatus(input.NextStatus) && (!input.IsSaved || input.PreviousStatus === 'Proposed') && !input.IdentityChanged && !input.ContentChanged;
}

/**
 * True when the contradiction sweep re-opens an existing `Rejected` `Contradicts` edge back to
 * `Proposed` inside {@link GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION} without changing endpoints
 * or graph identity (Decision A67 / Finding 1214).
 */
export function IsContradictionSweepReopenTransition(input: GraphEdgeApprovalInput): boolean {
    return (
        input.InContradictionSweepReopenScope === true &&
        input.IsSaved &&
        !input.StatusOrIdSetByVariable &&
        input.PreviousStatus === 'Rejected' &&
        input.NextStatus === 'Proposed' &&
        !input.IdentityChanged &&
        (input.EdgeTypeName ?? '').trim().toLowerCase() === 'contradicts'
    );
}

/** Pure fail-closed gate for approval decisions on `MJ: Graph Edges` (see {@link GraphEdgeSaveNeedsApproval}). */
export function EvaluateGraphEdgeApproval(input: GraphEdgeApprovalInput): GraphEdgeApprovalVerdict {
    if (
        !GraphEdgeSaveNeedsApproval(input) ||
        IsPipelinePolicyApprovedCreate(input) ||
        IsProposalAutoApprovedEdgeTransition(input) ||
        IsContradictionSweepReopenTransition(input)
    ) {
        return { Error: null, ShouldStampReview: false };
    }
    const denial = ApproveEdgesDenialReason(input.User, input.Authorizations);
    if (denial) {
        return { Error: approvalError(denial, input.NextStatus), ShouldStampReview: false };
    }
    return { Error: null, ShouldStampReview: true };
}

/**
 * Why `user` may not exercise `Graph: Approve Edges`, or `null` when it may. Fail closed: a missing
 * caller, an unseeded authorization and an empty authorization list all deny.
 */
export function ApproveEdgesDenialReason(user: UserInfo | undefined, authorizations: AuthorizationInfo[] | undefined): string | null {
    if (!user) {
        return `requires an authenticated caller with "${GRAPH_APPROVE_EDGES_AUTHORIZATION}"`;
    }
    const [check] = EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], user, authorizations ?? []);
    if (!check || check.Unknown) {
        return `requires "${GRAPH_APPROVE_EDGES_AUTHORIZATION}", which is not configured in this system`;
    }
    if (!check.Allowed) {
        return `requires "${GRAPH_APPROVE_EDGES_AUTHORIZATION}", which the caller does not hold`;
    }
    return null;
}

/**
 * The refusal for deleting an edge whose stored `Status` is `storedStatus`, or `null` when allowed.
 * Removing an `Approved` edge undoes a review decision, so it needs `Graph: Approve Edges`; a
 * `Proposed` or `Rejected` edge may be deleted by anyone the entity permissions allow.
 *
 * The one exception is the Content Pipeline retracting the evidence of a chunk it deletes
 * (`pipelineRetraction`, true only inside {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION}): an
 * `Inferred` edge whose chunk is gone is not a decision anyone made to keep, so it may go. A
 * `Declared` edge is never covered.
 */
export function GraphEdgeDeleteRefusal(
    storedStatus: MJGraphEdgeEntity['Status'] | null | undefined,
    user: UserInfo | undefined,
    authorizations: AuthorizationInfo[] | undefined,
    pipelineRetraction?: { InScope: boolean; Origin: MJGraphEdgeEntity['Origin'] | null | undefined },
): string | null {
    if (storedStatus !== 'Approved' && storedStatus !== 'Provisional') {
        return null;
    }
    if (pipelineRetraction?.InScope && pipelineRetraction.Origin === 'Inferred') {
        return null;
    }
    const denial = ApproveEdgesDenialReason(user, authorizations);
    const label = storedStatus === 'Provisional' ? 'provisional' : 'approved';
    return denial ? `Deleting a${storedStatus === 'Provisional' ? '' : 'n'} ${label} graph edge is a review decision and ${denial}.` : null;
}

/**
 * True while the current async call chain is inside a {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION}
 * server operation scope bound to `user` (`ServerOperationScopeManager.IsOperationActive`). Frames
 * outside the innermost client CRUD boundary are masked, so a GraphQL, REST or transaction-group save
 * never sees one.
 */
export function IsInGraphPipelineApprovalScope(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], GRAPH_EDGES_ENTITY_NAME, user);
}

/** Resolves an active Slice 5.3 auto-approval scope for a SAVED edge (Findings 587 & 588). */
export function ResolveGraphEdgeProposalAutoApprovalScope(
    edgeId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): GraphProposalAutoApprovalScope | null {
    return ResolveProposalAutoApprovalScope(GRAPH_EDGES_ENTITY_NAME, edgeId, isSaved, user);
}

/** Returns `'AI Reviewer'` or `'Policy'` when inside a Slice 5.3 auto-approval scope bound to this saved edge (D42 / Finding 588). */
export function ResolveGraphEdgeProposalAutoApprovalMode(
    edgeId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): 'Policy' | 'AI Reviewer' | null {
    return ResolveProposalAutoApprovalScope(GRAPH_EDGES_ENTITY_NAME, edgeId, isSaved, user)?.Mode ?? null;
}

/**
 * True while the current async call chain is inside a {@link GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION}
 * server operation scope bound to `user` and this specific saved edge ID (Decision A67 / Finding 1214).
 */
export function IsInContradictionSweepReopenScope(
    edgeId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): boolean {
    if (!user || !isSaved || !edgeId || edgeId.trim().length === 0) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION],
        GRAPH_EDGES_ENTITY_NAME,
    );
    if (!frame || frame.source !== 'ServerEngine') {
        return false;
    }
    return Boolean(
        frame.userId &&
            UUIDsEqual(frame.userId, user.ID) &&
            frame.targetRecordId &&
            UUIDsEqual(frame.targetRecordId, edgeId),
    );
}

/**
 * True while the current async call chain is inside a {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION}
 * server operation scope bound to `user`. Masked the same way as {@link IsInGraphPipelineApprovalScope}.
 */
export function IsInGraphPipelineRetractionScope(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION], GRAPH_EDGES_ENTITY_NAME, user);
}

function approvalError(reason: string, nextStatus: MJGraphEdgeEntity['Status'] | null | undefined): ValidationErrorInfo {
    return new ValidationErrorInfo(
        'Status',
        `Saving this graph edge as "${nextStatus ?? ''}" is an approval decision and ${reason}. ` +
            'Save it as "Proposed" for a reviewer instead.',
        nextStatus,
        ValidationErrorType.Failure,
    );
}

/** Columns whose change on an `Approved` edge re-approves a different edge. */
const IDENTITY_FIELDS = ['GraphID', 'EdgeTypeID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'] as const;

/** Columns whose change on an `Approved` edge re-approves different content. */
const CONTENT_FIELDS = ['Description', 'Weight', 'Origin', 'Attributes', 'Confidence', 'AuthorityTierID', 'ApprovalMode', 'ApprovedByUserID', 'ApprovedAt'] as const;

/** Edge payload/link columns permitted via `'Use'` `TransactionVariable` ONLY when creating a new `Proposed` edge (`!IsSaved && Status === 'Proposed'`). */
const EDGE_TX_VAR_CREATE_ALLOWED_FIELDS = [
    'SourceRecordID',
    'TargetRecordID',
    'Weight',
    'Confidence',
    'Description',
    'Origin',
    'AuthorityTierID',
] as const;

/** Edge record-ID link columns allowed on `Proposed` creates that require matching PK `Define` and post-resolution validation in `Validate()`. */
const EDGE_TX_VAR_ENDPOINT_LINK_FIELDS = [
    'SourceRecordID',
    'TargetRecordID',
] as const;

/**
 * Server-side `MJ: Graph Edges` entity enforcing Phase G1.3 write-time invariants and D42 approval stamps:
 * - No self-loops
 * - Record ID length <= 400 chars
 * - Refuses an `EdgeTypeID` that is unknown, provider-only (`AllowStored = false`) or scoped to another graph
 * - Enforces `MJ: Graph Edge Type Endpoints` source/target entity constraints via `GraphEngine.Instance.ValidateEdgeEndpoint`
 * - Canonicalizes undirected (`IsDirected = false`) edge endpoint orientation (lower `<entityID>|<recordID>` key first)
 * - Requires `Graph: Approve Edges` for every approval decision, whatever the `Origin`, including creating
 *   an edge that starts `Approved` and editing or deleting an `Approved` edge ({@link EvaluateGraphEdgeApproval},
 *   {@link GraphEdgeDeleteRefusal}), stamps `ReviewedByUserID` / `ReviewedAt` into `Attributes`, and maintains
 *   the server-owned D42 columns `ApprovalMode`, `ApprovedByUserID`, and `ApprovedAt`; the Content Pipeline's
 *   policy-approved `Inferred` edges are the one exception ({@link IsPipelinePolicyApprovedCreate})
 * - Refuses any save where a client sets, modifies, or binds `ApprovalMode`, `ApprovedByUserID`, or `ApprovedAt`,
 *   or alters `ReviewedByUserID`/`ReviewedAt` in `Attributes` ({@link FindReviewStampChange})
 * - Verifies `Source` and `Target` endpoint records exist, as the caller, via batched `RunViews` (`count_only`)
 *
 * Every check fails closed: graph metadata that cannot be loaded is a validation error, not a pass.
 */
@RegisterClass(BaseEntity, 'MJ: Graph Edges')
export class MJGraphEdgeEntityServer extends MJGraphEdgeEntity {
    private _serverStampedApproval: EdgeApprovalStampSnapshot | null = null;
    private _serverStampedFingerprintAttr: string | null = null;
    private _inSystemUnredactedSave = false;

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        let result: ValidationResult;
        if (typeof super.Validate === 'function') {
            result = super.Validate();
        } else {
            result = new ValidationResult();
            result.Success = true;
        }
        const txVarProvider = IsGraphDataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        const txVarError = this.evaluateEdgeTxVarPolicyError(txVarProvider);
        if (txVarError) {
            result.Errors.push(txVarError);
            result.Success = false;
            return result;
        }
        const allowCreateVars = !this.IsSaved && this.Status === 'Proposed';
        if (allowCreateVars) {
            const suppressedNullFields = new Set<string>();
            for (const fieldName of EDGE_TX_VAR_ENDPOINT_LINK_FIELDS) {
                const rawVal = fieldName === 'SourceRecordID' ? this.SourceRecordID : this.TargetRecordID;
                if ((rawVal == null || String(rawVal).trim().length === 0) && IsUnresolvedUseTransactionVariable(this, fieldName)) {
                    suppressedNullFields.add(fieldName.toLowerCase());
                }
            }
            if (suppressedNullFields.size > 0 && result.Errors.length > 0) {
                const retained = result.Errors.filter(
                    (err) => !(suppressedNullFields.has(err.Source.trim().toLowerCase()) && /cannot be null/i.test(err.Message)),
                );
                if (retained.length !== result.Errors.length) {
                    result.Errors.length = 0;
                    result.Errors.push(...retained);
                    result.Success = result.Errors.length === 0;
                }
            }
            // Once SetEntityValuesFromVariables populates a bound link/type field (IsProcessed === true),
            // validate full edge invariants + undirected normalization synchronously before SQL execution.
            if (HasResolvedUseTransactionVariable(this, [...EDGE_TX_VAR_CREATE_ALLOWED_FIELDS])) {
                const edgeType = GraphEngine.Instance.Loaded ? this.resolveEdgeType(this.EdgeTypeID) : undefined;
                this.canonicalizeUndirectedEndpoints(edgeType);
                const invariantErrors = ValidateGraphEdgeInvariants(
                    {
                        GraphID: this.GraphID,
                        EdgeTypeID: this.EdgeTypeID,
                        SourceEntityID: this.SourceEntityID,
                        SourceRecordID: this.SourceRecordID,
                        TargetEntityID: this.TargetEntityID,
                        TargetRecordID: this.TargetRecordID,
                    },
                    edgeType,
                    undefined,
                    { SkipEndpointTypeChecks: !GraphEngine.Instance.Loaded },
                );
                if (GraphEngine.Instance.Loaded && this.EdgeTypeID && !edgeType) {
                    invariantErrors.push(
                        new ValidationErrorInfo(
                            'EdgeTypeID',
                            `Edge type "${this.EdgeTypeID}" is not a known graph edge type.`,
                            this.EdgeTypeID,
                            ValidationErrorType.Failure,
                        ),
                    );
                }
                if (invariantErrors.length > 0) {
                    result.Errors.push(...invariantErrors);
                    result.Success = false;
                }
            }
        }
        return result;
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Graph Edges' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = IsGraphDataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const allowedPersonal = await EnforcePersonalGraphDirectLoadAsync(this, 'MJ: Graph Edges');
        if (!allowedPersonal) {
            return false;
        }
        return EnforceGraphEdgeContradictionDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }

        const provider = this.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return this.fail(result, new ValidationErrorInfo('EdgeTypeID', 'Graph edges can only be validated against a metadata provider.', this.EdgeTypeID, ValidationErrorType.Failure));
        }
        const engineError = await this.ensureGraphEngine(provider);
        if (engineError) {
            return this.fail(result, engineError);
        }

        const edgeType = this.resolveEdgeType(this.EdgeTypeID);
        this.canonicalizeUndirectedEndpoints(edgeType);

        const allowCreateVars = !this.IsSaved && this.Status === 'Proposed';
        const skipSourceEmpty =
            allowCreateVars && IsUnresolvedUseTransactionVariable(this, 'SourceRecordID') && !(this.SourceRecordID?.trim());
        const skipTargetEmpty =
            allowCreateVars && IsUnresolvedUseTransactionVariable(this, 'TargetRecordID') && !(this.TargetRecordID?.trim());
        const errors = ValidateGraphEdgeInvariants(
            {
                GraphID: this.GraphID,
                EdgeTypeID: this.EdgeTypeID,
                SourceEntityID: this.SourceEntityID,
                SourceRecordID: this.SourceRecordID,
                TargetEntityID: this.TargetEntityID,
                TargetRecordID: this.TargetRecordID,
            },
            edgeType,
            undefined,
            {
                SkipSourceRecordEmptyCheck: skipSourceEmpty,
                SkipTargetRecordEmptyCheck: skipTargetEmpty,
            },
        );
        if (this.EdgeTypeID && !edgeType) {
            errors.push(new ValidationErrorInfo('EdgeTypeID', `Edge type "${this.EdgeTypeID}" is not a known graph edge type.`, this.EdgeTypeID, ValidationErrorType.Failure));
        }

        const clientStampError = this.evaluateClientApprovalStampError();
        if (clientStampError) {
            errors.push(clientStampError);
        }

        // Finding 1238: `conceptContentFingerprints` is strictly server-owned across ALL saves
        // (including creates, updates to already-Rejected edges, and Approver saves).
        const fingerprintTamperError = this.evaluateClientFingerprintTamperError();
        if (fingerprintTamperError) {
            errors.push(fingerprintTamperError);
        }
        const txVarError = this.evaluateEdgeTxVarPolicyError(provider);
        if (txVarError) {
            errors.push(txVarError);
        }
        const personalBoundaryError = await ValidatePersonalGraphEdgeBoundaryAsync(
            this,
            provider,
            this.IsSaved ? 'update' : 'create',
            edgeType,
        );
        if (personalBoundaryError) {
            errors.push(personalBoundaryError);
        }

        const approvalInput: GraphEdgeApprovalInput = {
            IsSaved: this.IsSaved,
            Origin: this.Origin,
            PreviousStatus: this.previousStatus(),
            NextStatus: this.Status,
            IdentityChanged: this.IsSaved && this.isEdgeFieldSetOrDirty(IDENTITY_FIELDS),
            ContentChanged: this.IsSaved && this.isEdgeFieldSetOrDirty(CONTENT_FIELDS),
            StatusOrIdSetByVariable: IsSetByTransactionVariable(this, ['Status', 'ID']),
            User: this.ContextCurrentUser,
            Authorizations: provider.Authorizations,
            InPipelineApprovalScope: IsInGraphPipelineApprovalScope(this.ContextCurrentUser),
            ProposalAutoApprovalMode: ResolveGraphEdgeProposalAutoApprovalMode(this.ID, this.IsSaved, this.ContextCurrentUser),
            InContradictionSweepReopenScope: IsInContradictionSweepReopenScope(this.ID, this.IsSaved, this.ContextCurrentUser),
            EdgeTypeName: edgeType?.Name ?? null,
        };
        const isReopenTransition = IsContradictionSweepReopenTransition(approvalInput);
        const isRedactedStandaloneValidate =
            this.IsSaved && IsGraphEdgeRedactedOnLoad(this) && !this._inSystemUnredactedSave && !isReopenTransition;
        if (isRedactedStandaloneValidate) {
            const redactedEditError = CheckRedactedGraphEdgeClientEditError(this);
            if (redactedEditError) {
                errors.push(redactedEditError);
            }
        }

        const approval = await this.evaluateApprovalAsync(approvalInput, provider);
        if (approval.Error) {
            errors.push(approval.Error);
        } else if (!clientStampError) {
            const useError = await this.evaluateUseAccessErrorAsync(provider);
            if (useError) {
                errors.push(useError);
            } else if (approval.ShouldStampReview && this.ContextCurrentUser?.ID) {
                if (!isRedactedStandaloneValidate) {
                    this.stampReview(this.ContextCurrentUser.ID);
                }
            } else {
                const forgedKey = FindReviewStampChange(this.storedAttributes(), this.Attributes);
                if (forgedKey) {
                    errors.push(
                        new ValidationErrorInfo(
                            'Attributes',
                            `"${forgedKey}" in Attributes is recorded by the server when an edge is reviewed; it cannot be set, changed or removed.`,
                            this.Attributes,
                            ValidationErrorType.Failure,
                        ),
                    );
                }
            }
        }

        if (errors.length === 0 && this.endpointsDirty()) {
            const initialProv = { IsSaved: this.IsSaved, GraphID: this.GraphID, EdgeTypeName: edgeType?.Name, Origin: this.Origin, Status: this.Status, SourceEntityID: this.SourceEntityID, SourceRecordID: this.SourceRecordID };
            const useInitialProv = IsInitialPipelineProvenanceEdge(initialProv, provider, this.ContextCurrentUser);
            if (useInitialProv) { errors.push(...(await CheckInitialPipelineProvenanceSource(initialProv, provider, this.ContextCurrentUser))); }
            const skipSourceExistCheck =
                useInitialProv ||
                (allowCreateVars && IsUnresolvedUseTransactionVariable(this, 'SourceRecordID'));
            const skipTargetExistCheck =
                allowCreateVars && IsUnresolvedUseTransactionVariable(this, 'TargetRecordID');
            errors.push(
                ...(await CheckGraphEdgeEndpointsExist(
                    {
                        SourceEntityID: skipSourceExistCheck ? null : this.SourceEntityID,
                        SourceRecordID: skipSourceExistCheck ? null : this.SourceRecordID,
                        TargetEntityID: skipTargetExistCheck ? null : this.TargetEntityID,
                        TargetRecordID: skipTargetExistCheck ? null : this.TargetRecordID,
                    },
                    provider,
                    this.ContextCurrentUser,
                )),
            );
        }

        if (errors.length > 0) {
            result.Errors.push(...errors);
            result.Success = false;
            return result;
        }

        const fpStampError = await this.maybeStampContradictionRejectionFingerprintsAsync(
            provider,
            edgeType,
            approvalInput,
            !isRedactedStandaloneValidate,
        );
        if (fpStampError) {
            result.Errors.push(fpStampError);
            result.Success = false;
            return result;
        }
        this.applyServerApprovalStamp(approvalInput, approval.ShouldStampReview);
        return result;
    }

    /** Enforces client approval-stamp refusal and applies D42 server stamps even when `ReplayOnly` or `SkipAsyncValidation` is used. */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isRedactedSave =
            this.IsSaved &&
            IsGraphEdgeRedactedOnLoad(this) &&
            !IsInContradictionSweepReopenScope(this.ID, this.IsSaved, this.ContextCurrentUser);
        if (isRedactedSave) {
            const redactedEditError = CheckRedactedGraphEdgeClientEditError(this);
            if (redactedEditError) {
                return this.refuseOperation('update', redactedEditError.Message);
            }
            const provider = this.ProviderToUse;
            if (!IsGraphDataProvider(provider)) {
                return this.refuseOperation('update', 'Graph edges can only be saved against a metadata provider.');
            }
            const hydrateErr = await HydrateUnredactedGraphEdgeFieldsForSaveAsync(this, provider);
            if (hydrateErr) {
                return this.refuseOperation('update', hydrateErr);
            }
            this._inSystemUnredactedSave = true;
            try {
                return await this.executeSaveBodyAsync(options);
            } finally {
                this._inSystemUnredactedSave = false;
                ReapplyRestrictedContradictionEdgeRedaction(this);
            }
        }
        return this.executeSaveBodyAsync(options);
    }

    private async executeSaveBodyAsync(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const stampError = this.evaluateClientApprovalStampError();
            if (stampError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', stampError.Message);
            }
            const fpTamperError = this.evaluateClientFingerprintTamperError();
            if (fpTamperError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', fpTamperError.Message);
            }
            const provider = this.ProviderToUse;
            if (!IsGraphDataProvider(provider)) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', 'Graph edges can only be validated against a metadata provider.');
            }
            const txVarError = this.evaluateEdgeTxVarPolicyError(provider);
            if (txVarError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', txVarError.Message);
            }
            const edgeType = this.resolveEdgeType(this.EdgeTypeID);
            this.canonicalizeUndirectedEndpoints(edgeType);
            const personalBoundaryError = await ValidatePersonalGraphEdgeBoundaryAsync(
                this,
                provider,
                this.IsSaved ? 'update' : 'create',
                edgeType,
            );
            if (personalBoundaryError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', personalBoundaryError.Message);
            }
            const approvalInput: GraphEdgeApprovalInput = {
                IsSaved: this.IsSaved,
                Origin: this.Origin,
                PreviousStatus: this.previousStatus(),
                NextStatus: this.Status,
                IdentityChanged: this.IsSaved && this.isEdgeFieldSetOrDirty(IDENTITY_FIELDS),
                ContentChanged: this.IsSaved && this.isEdgeFieldSetOrDirty(CONTENT_FIELDS),
                StatusOrIdSetByVariable: IsSetByTransactionVariable(this, ['Status', 'ID']),
                User: this.ContextCurrentUser,
                Authorizations: provider.Authorizations,
                InPipelineApprovalScope: IsInGraphPipelineApprovalScope(this.ContextCurrentUser),
                ProposalAutoApprovalMode: ResolveGraphEdgeProposalAutoApprovalMode(this.ID, this.IsSaved, this.ContextCurrentUser),
                InContradictionSweepReopenScope: IsInContradictionSweepReopenScope(this.ID, this.IsSaved, this.ContextCurrentUser),
                EdgeTypeName: edgeType?.Name ?? null,
            };
            const approval = await this.evaluateApprovalAsync(approvalInput, provider);
            if (approval.Error) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', approval.Error.Message);
            }
            const useError = await this.evaluateUseAccessErrorAsync(provider);
            if (useError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', useError.Message);
            }
            if (approval.ShouldStampReview && this.ContextCurrentUser?.ID) {
                this.stampReview(this.ContextCurrentUser.ID);
            }
            const fpStampError = await this.maybeStampContradictionRejectionFingerprintsAsync(provider, edgeType, approvalInput);
            if (fpStampError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', fpStampError.Message);
            }
            this.applyServerApprovalStamp(approvalInput, approval.ShouldStampReview);
        }
        const saved = await super.Save(options);
        if (saved) {
            this._serverStampedApproval = null;
            this._serverStampedFingerprintAttr = null;
        }
        return saved;
    }

    /**
     * Makes sure `GraphEngine` has its edge types and endpoint constraints. `Config` is a no-op once
     * loaded; on a server `BaseEngine` loads it as the system user, so the shared cache never takes
     * this caller's scope. A failure is returned as an error: validating against an empty cache
     * would skip the edge-type checks.
     */
    private async ensureGraphEngine(provider: GraphDataProvider): Promise<ValidationErrorInfo | null> {
        try {
            await GraphEngine.Instance.Config(false, this.ContextCurrentUser, provider);
            return GraphEngine.Instance.Loaded
                ? null
                : new ValidationErrorInfo('EdgeTypeID', 'Graph metadata could not be loaded to validate this edge.', this.EdgeTypeID, ValidationErrorType.Failure);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            return new ValidationErrorInfo('EdgeTypeID', `Graph metadata could not be loaded to validate this edge: ${msg}`, this.EdgeTypeID, ValidationErrorType.Failure);
        }
    }

    private canonicalizeUndirectedEndpoints(edgeType: MJGraphEdgeTypeEntity | undefined): void {
        if (!edgeType || edgeType.IsDirected || !this.SourceEntityID || !this.TargetEntityID || !this.SourceRecordID || !this.TargetRecordID) {
            return;
        }
        const canonical = CanonicalizeUndirectedEdgeEndpoints(this.SourceEntityID, this.SourceRecordID, this.TargetEntityID, this.TargetRecordID);
        if (canonical.Swapped) {
            this.SourceEntityID = canonical.SourceEntityID;
            this.SourceRecordID = canonical.SourceRecordID;
            this.TargetEntityID = canonical.TargetEntityID;
            this.TargetRecordID = canonical.TargetRecordID;
        }
    }

    /**
     * Refuses deleting an `Approved` or `Provisional` edge without `Graph: Approve Edges` or
     * per-graph `Approve` permission (D3 / 5b), except an `Inferred` edge the Content Pipeline
     * retracts inside its retraction scope; and requires per-graph `Use` permission for unapproved
     * edge deletes outside retraction scope.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = this.ProviderToUse;
        const graphProvider = IsGraphDataProvider(provider) ? provider : undefined;
        const storedStatus = this.previousStatus() ?? this.Status;
        const inRetractionScope = IsInGraphPipelineRetractionScope(this.ContextCurrentUser);
        const storedGraphId = ResolveStoredGraphId(this);
        if (graphProvider) {
            const personalDelErr = await ValidatePersonalGraphEdgeBoundaryAsync(this, graphProvider, 'delete');
            if (personalDelErr) {
                return this.refuseOperation('delete', personalDelErr.Message);
            }
        }

        let refusal: string | null = null;
        if (storedStatus !== 'Approved' && storedStatus !== 'Provisional') {
            if (!inRetractionScope) {
                const useErr = await CheckGraphUseAuthorization(this.ContextCurrentUser, [storedGraphId], graphProvider);
                refusal = useErr ? useErr.Message : null;
            }
        } else if (!(inRetractionScope && this.Origin === 'Inferred')) {
            const globalDenial = ApproveEdgesDenialReason(this.ContextCurrentUser, graphProvider?.Authorizations);
            const denial = await CheckGraphApproveAuthorization(
                this.ContextCurrentUser,
                [storedGraphId],
                graphProvider,
                globalDenial,
            );
            if (denial) {
                const label = storedStatus === 'Provisional' ? 'provisional' : 'approved';
                refusal = `Deleting a${storedStatus === 'Provisional' ? '' : 'n'} ${label} graph edge is a review decision and ${denial}.`;
            }
        }

        if (refusal) {
            return this.refuseOperation('delete', refusal);
        }
        if (options?.ReplayOnly) {
            return super.Delete(options);
        }
        const edgeID = this.ID;
        const txProvider =
            provider && 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider
                ? (provider as Parameters<typeof RunInEntityTransaction>[0])
                : undefined;
        const deleteAbort = Symbol('edge-delete-aborted');
        try {
            let deleted = false;
            await RunInEntityTransaction(txProvider, async () => {
                // Findings 455 & 457: detach AppliedGraphEdgeID / SourceGraphEdgeID on linked
                // proposal rows in the same tx (keeping proposals as history) before deleting.
                if (edgeID && graphProvider) {
                    await DetachProposalReferencesForGraphTarget('Edge', edgeID, this.ContextCurrentUser, graphProvider);
                }
                deleted = await super.Delete(options);
                if (!deleted) {
                    throw deleteAbort;
                }
            });
            return deleted;
        } catch (err: unknown) {
            if (err === deleteAbort) {
                return false;
            }
            const message = err instanceof Error ? err.message : String(err);
            LogError(`MJGraphEdgeEntityServer.Delete failed for edge '${edgeID}': ${message}`);
            return this.refuseOperation('delete', message);
        }
    }

    private async evaluateApprovalAsync(
        approvalInput: GraphEdgeApprovalInput,
        provider: GraphDataProvider,
    ): Promise<GraphEdgeApprovalVerdict> {
        if (approvalInput.StatusOrIdSetByVariable) {
            return {
                Error: new ValidationErrorInfo(
                    'Status',
                    'Status and ID on MJ: Graph Edges cannot be bound via transaction variables.',
                    approvalInput.NextStatus,
                    ValidationErrorType.Failure,
                ),
                ShouldStampReview: false,
            };
        }
        if (
            !GraphEdgeSaveNeedsApproval(approvalInput) ||
            IsPipelinePolicyApprovedCreate(approvalInput) ||
            IsContradictionSweepReopenTransition(approvalInput)
        ) {
            return { Error: null, ShouldStampReview: false };
        }
        const autoScope = ResolveGraphEdgeProposalAutoApprovalScope(this.ID, this.IsSaved, approvalInput.User);
        if (autoScope) {
            const autoErr = await VerifyAutoApprovalInEntityServerAsync(
                {
                    Kind: 'Edge',
                    ID: this.ID,
                    GraphID: this.GraphID,
                    GraphIDChanged: Boolean(this.GetFieldByName('GraphID')?.Dirty),
                    IsSaved: this.IsSaved,
                    PreviousStatus: approvalInput.PreviousStatus,
                    NextStatus: approvalInput.NextStatus,
                    EntityContextUserID: this.ContextCurrentUser?.ID ?? null,
                },
                autoScope.Mode,
                autoScope.OperationToken,
                provider,
                autoScope.FrameUserID,
            );
            return { Error: autoErr, ShouldStampReview: false };
        }
        const globalDenial = ApproveEdgesDenialReason(approvalInput.User, approvalInput.Authorizations);
        const denial = await CheckGraphApproveAuthorization(approvalInput.User, CollectAffectedGraphIds(this), provider, globalDenial);
        if (!denial && this.IsSaved && approvalInput.PreviousStatus !== 'Approved' && approvalInput.NextStatus === 'Approved') {
            const oldApproverField = this.GetFieldByName('ApprovedByUserID')?.OldValue;
            const oldApproverId = typeof oldApproverField === 'string' ? oldApproverField : null;
            const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                {
                    TargetKind: 'Edge',
                    TargetID: this.ID,
                    ActingUser: approvalInput.User,
                    KnownApprovedByUserID: oldApproverId,
                },
                provider,
            );
            if (refusal) {
                return { Error: new ValidationErrorInfo('Status', refusal, approvalInput.NextStatus, ValidationErrorType.Failure), ShouldStampReview: false };
            }
        }
        return denial ? { Error: approvalError(denial, approvalInput.NextStatus), ShouldStampReview: false } : { Error: null, ShouldStampReview: true };
    }

    private async evaluateUseAccessErrorAsync(provider: GraphDataProvider): Promise<ValidationErrorInfo | null> {
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            return new ValidationErrorInfo('GraphID', 'GraphID on MJ: Graph Edges cannot be bound via transaction variables.', this.GraphID, ValidationErrorType.Failure);
        }
        if (
            IsInGraphPipelineApprovalScope(this.ContextCurrentUser) ||
            (this.IsSaved && ResolveGraphEdgeProposalAutoApprovalMode(this.ID, this.IsSaved, this.ContextCurrentUser) !== null)
        ) {
            return null;
        }
        return CheckGraphUseAuthorization(this.ContextCurrentUser, CollectAffectedGraphIds(this), provider);
    }

    /** The stored `Attributes` before this save; `null` for a create. */
    private storedAttributes(): string | null {
        if (!this.IsSaved) {
            return null;
        }
        const oldValue: unknown = this.GetFieldByName('Attributes')?.OldValue;
        return typeof oldValue === 'string' ? oldValue : null;
    }

    private previousStatus(): MJGraphEdgeEntity['Status'] | null {
        const oldValue: unknown = this.GetFieldByName('Status')?.OldValue;
        return oldValue === 'Approved' || oldValue === 'Provisional' || oldValue === 'Proposed' || oldValue === 'Rejected' ? oldValue : null;
    }

    private stampReview(userId: string): void {
        const attrObj = ParseGraphEdgeAttributeObject(this.Attributes);
        attrObj['ReviewedByUserID'] = userId;
        attrObj['ReviewedAt'] = new Date().toISOString();
        this.Attributes = JSON.stringify(attrObj);
    }

    private isEdgeFieldSetOrDirty(fields: readonly string[]): boolean {
        return fields.some((f) => this.GetFieldByName(f)?.Dirty === true) || IsSetByTransactionVariable(this, fields);
    }

    private evaluateEdgeTxVarPolicyError(provider?: GraphDataProvider): ValidationErrorInfo | null {
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID on MJ: Graph Edges cannot be bound via transaction variables.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        if (IsSetByTransactionVariable(this, [...EDGE_APPROVAL_STAMP_FIELDS])) {
            return new ValidationErrorInfo(
                'ApprovalMode',
                'ApprovalMode, ApprovedByUserID, and ApprovedAt on MJ: Graph Edges cannot be bound via transaction variables.',
                this.ApprovalMode,
                ValidationErrorType.Failure,
            );
        }
        if (IsSetByTransactionVariable(this, ['Attributes'])) {
            return new ValidationErrorInfo(
                'Attributes',
                'Attributes on MJ: Graph Edges cannot be bound via transaction variables.',
                this.Attributes,
                ValidationErrorType.Failure,
            );
        }
        if (IsSetByTransactionVariable(this, ['Status', 'ID'])) {
            return new ValidationErrorInfo(
                'Status',
                'Status and ID on MJ: Graph Edges cannot be bound via transaction variables.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        const allowCreateVars = !this.IsSaved && this.Status === 'Proposed';
        const useVars = GetNonSystemUseTransactionVariables(this);
        if (!allowCreateVars && useVars.length > 0) {
            return new ValidationErrorInfo(
                'Status',
                'Identity and content fields on saved or non-Proposed MJ: Graph Edges cannot be bound via transaction variables.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        if (allowCreateVars && useVars.length > 0) {
            const allowedLower = new Set(EDGE_TX_VAR_CREATE_ALLOWED_FIELDS.map((f) => f.toLowerCase()));
            for (const useVar of useVars) {
                const fieldLower = useVar.FieldName.trim().toLowerCase();
                if (!allowedLower.has(fieldLower)) {
                    return new ValidationErrorInfo(
                        useVar.FieldName,
                        `Field "${useVar.FieldName}" on MJ: Graph Edges cannot be bound via transaction variables.`,
                        this.Status,
                        ValidationErrorType.Failure,
                    );
                }
                if (fieldLower === 'sourcerecordid' || fieldLower === 'targetrecordid') {
                    const defineVar = FindDefineTransactionVariable(this, useVar);
                    if (!defineVar) {
                        return new ValidationErrorInfo(
                            useVar.FieldName,
                            `${useVar.FieldName} transaction variable "${useVar.Name ?? ''}" requires a matching Define variable in the TransactionGroup.`,
                            null,
                            ValidationErrorType.Failure,
                        );
                    }
                    const defineEntity = defineVar.EntityObject as {
                        readonly EntityInfo?: {
                            readonly ID?: string;
                            readonly PrimaryKeys?: ReadonlyArray<{ readonly Name: string }>;
                        };
                    };
                    const pkFields = defineEntity.EntityInfo?.PrimaryKeys;
                    const defineFieldLower = defineVar.FieldName.trim().toLowerCase();
                    const isDeclaredSinglePk =
                        pkFields && pkFields.length > 0
                            ? pkFields.length === 1 && pkFields[0].Name.trim().toLowerCase() === defineFieldLower
                            : defineFieldLower === 'id';
                    if (!isDeclaredSinglePk) {
                        return new ValidationErrorInfo(
                            useVar.FieldName,
                            `${useVar.FieldName} transaction variable must define the primary key field of the linked entity (refused non-PK Define field "${defineVar.FieldName}").`,
                            null,
                            ValidationErrorType.Failure,
                        );
                    }
                    const endpointEntityField = fieldLower === 'sourcerecordid' ? 'SourceEntityID' : 'TargetEntityID';
                    const edgeEndpointEntityId =
                        fieldLower === 'sourcerecordid' ? this.SourceEntityID : this.TargetEntityID;
                    if (!defineEntity.EntityInfo?.ID || !edgeEndpointEntityId || !UUIDsEqual(defineEntity.EntityInfo.ID, edgeEndpointEntityId)) {
                        const expectedEntityName = (edgeEndpointEntityId ? provider?.EntityByID(edgeEndpointEntityId)?.Name : null) ?? edgeEndpointEntityId ?? '';
                        return new ValidationErrorInfo(
                            useVar.FieldName,
                            `${useVar.FieldName} transaction variable entity "${defineEntity.EntityInfo?.ID ?? ''}" does not match ${endpointEntityField} ("${expectedEntityName}").`,
                            edgeEndpointEntityId ?? null,
                            ValidationErrorType.Failure,
                        );
                    }
                }
            }
        }
        return null;
    }

    private endpointsDirty(): boolean {
        return !this.IsSaved || this.isEdgeFieldSetOrDirty(['SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID']);
    }

    private fail(result: ValidationResult, error: ValidationErrorInfo): ValidationResult {
        result.Errors.push(error);
        result.Success = false;
        return result;
    }

    private evaluateClientApprovalStampError(): ValidationErrorInfo | null {
        if (IsSetByTransactionVariable(this, [...EDGE_APPROVAL_STAMP_FIELDS])) {
            return new ValidationErrorInfo(
                'ApprovalMode',
                'ApprovalMode, ApprovedByUserID, and ApprovedAt are maintained by the server and cannot be bound via transaction variables.',
                this.ApprovalMode,
                ValidationErrorType.Failure,
            );
        }

        if (this.matchesLastServerStamp()) {
            return null;
        }

        if (!this.IsSaved) {
            for (const fieldName of EDGE_APPROVAL_STAMP_FIELDS) {
                const value = fieldName === 'ApprovalMode' ? this.ApprovalMode : fieldName === 'ApprovedByUserID' ? this.ApprovedByUserID : this.ApprovedAt;
                if (value != null || this.GetFieldByName(fieldName)?.Dirty) {
                    return this.clientStampError(fieldName, value);
                }
            }
            return null;
        }

        for (const fieldName of EDGE_APPROVAL_STAMP_FIELDS) {
            if (this.GetFieldByName(fieldName)?.Dirty) {
                const value = fieldName === 'ApprovalMode' ? this.ApprovalMode : fieldName === 'ApprovedByUserID' ? this.ApprovedByUserID : this.ApprovedAt;
                return this.clientStampError(fieldName, value);
            }
        }
        return null;
    }

    private matchesLastServerStamp(): boolean {
        if (!this._serverStampedApproval) {
            return false;
        }
        return (
            (this.ApprovalMode ?? null) === (this._serverStampedApproval.ApprovalMode ?? null) &&
            (this.ApprovedByUserID ?? null) === (this._serverStampedApproval.ApprovedByUserID ?? null) &&
            edgeDateToMillis(this.ApprovedAt) === this._serverStampedApproval.ApprovedAtMs
        );
    }

    private clientStampError(field: EdgeApprovalStampField, value: unknown): ValidationErrorInfo {
        return new ValidationErrorInfo(
            field,
            `"${field}" is a server-maintained approval stamp (D42) and cannot be set or modified by a client.`,
            value,
            ValidationErrorType.Failure,
        );
    }

    /**
     * Applies D42 approval stamp lifecycle rules after validation passes:
     * - Entering `Approved` or `Provisional` (or editing governed fields on one as a person):
     *   stamps `ApprovalMode = 'Policy'` (pipeline policy create) or `'Person'` (authorized human)
     *   with `ApprovedByUserID` (null for Policy) and `ApprovedAt`.
     * - Leaving `Approved` or `Provisional` (e.g. `Proposed`, `Rejected`):
     *   clears all three columns to `null`.
     */
    private applyServerApprovalStamp(input: GraphEdgeApprovalInput, shouldStampPerson: boolean): void {
        const effectiveNextStatus = !this.IsSaved && this.Status == null ? 'Approved' : this.Status;
        const enteringOrStayingApproved = isApprovedOrProvisionalEdgeStatus(effectiveNextStatus);
        const leavingApproved = this.IsSaved && isApprovedOrProvisionalEdgeStatus(input.PreviousStatus) && !enteringOrStayingApproved;

        if (enteringOrStayingApproved) {
            const autoMode = IsPipelinePolicyApprovedCreate(input)
                ? 'Policy'
                : IsProposalAutoApprovedEdgeTransition(input)
                  ? input.ProposalAutoApprovalMode ?? null
                  : null;
            if (autoMode) {
                this.setApprovalStamp(autoMode, null, new Date());
            } else if (shouldStampPerson && this.ContextCurrentUser?.ID) {
                this.setApprovalStamp('Person', this.ContextCurrentUser.ID, new Date());
            }
            return;
        }

        if (leavingApproved) {
            this.setApprovalStamp(null, null, null);
        }
    }

    private evaluateClientFingerprintTamperError(): ValidationErrorInfo | null {
        if (
            this._serverStampedFingerprintAttr !== null &&
            (this.Attributes ?? null) === this._serverStampedFingerprintAttr
        ) {
            return null;
        }
        if (HasContradictionFingerprintAttributeChange(this.storedAttributes(), this.Attributes)) {
            return new ValidationErrorInfo(
                'Attributes',
                `"${GRAPH_EDGE_FINGERPRINT_ATTRIBUTE_KEY}" in Attributes is recorded by the server when a Contradicts edge is rejected (A67); it cannot be added, changed, or removed.`,
                this.Attributes,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private async maybeStampContradictionRejectionFingerprintsAsync(
        provider: GraphDataProvider,
        edgeType: MJGraphEdgeTypeEntity | undefined,
        approvalInput: GraphEdgeApprovalInput,
        applyToEntity = true,
    ): Promise<ValidationErrorInfo | null> {
        if (
            approvalInput.NextStatus !== 'Rejected' ||
            (edgeType?.Name ?? '').trim().toLowerCase() !== 'contradicts'
        ) {
            return null;
        }
        if (approvalInput.IsSaved && approvalInput.PreviousStatus === 'Rejected') {
            return null;
        }
        const stampResult = await ComputeRejectedContradictionEdgeAttributesAsync(
            {
                EdgeID: this.ID,
                SourceEntityID: this.SourceEntityID,
                SourceRecordID: this.SourceRecordID,
                TargetEntityID: this.TargetEntityID,
                TargetRecordID: this.TargetRecordID,
                ExistingAttributes: this.Attributes,
            },
            provider,
            this.ContextCurrentUser,
        );
        if (stampResult.Status === 'Failed') {
            return new ValidationErrorInfo(
                'Attributes',
                stampResult.ErrorMessage,
                this.Attributes,
                ValidationErrorType.Failure,
            );
        }
        if (stampResult.Status === 'Stamped' && applyToEntity) {
            this.Attributes = stampResult.Attributes;
            this._serverStampedFingerprintAttr = stampResult.Attributes;
        }
        return null;
    }

    private setApprovalStamp(
        mode: MJGraphEdgeEntity['ApprovalMode'],
        approvedByUserId: string | null,
        approvedAt: Date | null,
    ): void {
        this.ApprovalMode = mode;
        this.ApprovedByUserID = approvedByUserId;
        this.ApprovedAt = approvedAt;
        this._serverStampedApproval = {
            ApprovalMode: mode,
            ApprovedByUserID: approvedByUserId,
            ApprovedAtMs: approvedAt ? approvedAt.getTime() : null,
        };
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }

    private resolveEdgeType(edgeTypeId: string | null | undefined): MJGraphEdgeTypeEntity | undefined {
        if (!edgeTypeId) {
            return undefined;
        }
        const provider = IsGraphDataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        const edgeTypes =
            typeof GraphEngine.Instance.GetGraphMetadataForProvider === 'function'
                ? GraphEngine.Instance.GetGraphMetadataForProvider(provider).EdgeTypes
                : (GraphEngine.Instance.EdgeTypes ?? []);
        return edgeTypes.find((et) => UUIDsEqual(et.ID, edgeTypeId));
    }
}
