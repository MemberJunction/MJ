/**
 * @fileoverview Server-side entity subclass for `MJ: AI Agent Learning Cycle Proposals`
 * enforcing Frozen Test #8 and Wave 4 governance invariants (Findings 417, 421, 429, 448, 449,
 * 451, 455, 457, 463):
 *
 * 1. **Create status gate:** Only `'Draft'` or `'Awaiting Approval'` (or omitted -> `'Draft'`).
 * 2. **Proposer identity (`UserID`, Finding 449):** Always stamped from `ContextCurrentUser.ID`
 *    on create (ignoring caller-supplied values) and immutable on update.
 * 3. **1:1 `ApprovalRequestID` binding (Finding 448):** Setting or changing `ApprovalRequestID`
 *    is refused unless inside {@link GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION} carrying the
 *    exact request ID created in the same transaction (and never reassignable once set).
 * 4. **Server-derived `ClaimHash` & D68 dedup (Finding 463):** Computed on the server on create
 *    (ignoring caller-supplied `ClaimHash`), checked against previously `'Rejected'` proposals,
 *    and immutable on update.
 * 5. **Open-request status & field freeze (Finding 451):** While stored `Status === 'Awaiting Approval'`
 *    or `ApprovalRequestID != null`, every status transition (including `Awaiting Approval -> Draft`)
 *    and every edit to frozen business fields is refused outside settlement (`Applied`/`Rejected`),
 *    explicit server withdraw (`Rolled Back`), or target-delete FK detachment.
 * 6. **Immutable audit ledger (Finding 451):** `Delete()` is unconditionally refused.
 * 7. **Direct-load visibility (`Load` / `InnerLoad`):** Delegates to {@link EnforceProposalDirectLoadVisibility}.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_REQUESTS_ENTITY,
    BuildCanonProposalClaimHashScope,
    ComputeCanonProposalClaimHash,
    GetActiveLedgerCreatedApprovalRequestID,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GraphEngine,
    HasRejectedProposalWithClaimHash,
    IsCanonProposalSettlementRequestType,
    MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    CheckRedactedProposalClientEditError,
    EnforceProposalDirectLoadVisibility,
    HydrateUnredactedProposalFieldsForSaveAsync,
    IsProposalRedactedOnLoad,
    ReapplyRestrictedContradictionProposalRedaction,
    EnsureCanonProposalAndContextReadHooksRegistered,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
} from './CanonProposalAndContextReadSecurityHooks';
import {
    CheckRequiredRelationalConceptTarget,
    CheckServerOnlyProposalTxVars,
    ComputeAndStampServerScoreAsync,
    ExtractProposalPayloadGraphId,
    IsInProposalAIReviewStampScope,
    IsInProposalOverruleStampScope,
    IsInProposalScoreStampScope,
    IsInProposalVerificationStampScope,
    IsInProposalWithdrawScope,
    IsProposalVerificationFieldAtDefault,
    IsPureScoreStampUpdate,
    IsPureTargetDetachUpdate,
    PROPOSAL_SCORE_RELEVANT_DRAFT_FIELDS,
    PROPOSAL_SCORE_SERVER_ONLY_FIELDS,
    PROPOSAL_VERIFICATION_DEFAULT_VALUES,
    PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS,
    ValidateAuthoritativeAIReviewStampInDbAsync,
    ValidateCreateServerOnlyProposalFields,
    ValidateUpdateServerOnlyProposalFields,
    type ServerScoredProposalSnapshot,
} from './canonProposalServerGuards';

export {
    IsInProposalAIReviewStampScope,
    IsInProposalOverruleStampScope,
    IsInProposalScoreStampScope,
    IsInProposalVerificationStampScope,
    IsInProposalWithdrawScope,
    PROPOSAL_SCORE_SERVER_ONLY_FIELDS,
};

EnsureCanonProposalAndContextReadHooksRegistered();

type ProposalStatus = MJAIAgentLearningCycleProposalEntity['Status'];

const ALLOWED_CREATE_STATUSES: ReadonlySet<string> = new Set(['Draft', 'Awaiting Approval']);
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['Applied', 'Rejected', 'Rolled Back']);
const SETTLEMENT_ONLY_STATUSES: ReadonlySet<string> = new Set(['Applied', 'Rejected']);
const DETACHABLE_TARGET_FIELDS: ReadonlySet<string> = new Set(['AppliedGraphConceptID', 'AppliedGraphEdgeID']);
const RETRACTED_CONCEPT_STATUSES: ReadonlySet<MJGraphConceptEntity['Status']> = new Set(['Deprecated', 'Rejected']);
const RETRACTED_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set(['Rejected']);

interface TargetGraphResolution {
    readonly graphId: string | null;
    readonly error: ValidationErrorInfo | null;
}

/**
 * Business fields frozen while a proposal is `'Awaiting Approval'` / has an open `ApprovalRequestID`
 * (and after settlement) so a proposer can never mutate the payload or target record after a review
 * request has been raised (Findings 421 & 451 / Frozen Test #8).
 */
export const PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL = [
    'ProposalType',
    'ProblemKey',
    'Title',
    'Claim',
    'TestablePrediction',
    'ProposedPayload',
    'ClaimHash',
    'TargetAgentID',
    'CompanyID',
    'PrimaryScopeEntityID',
    'PrimaryScopeRecordID',
    'SecondaryScopes',
    'AppliedGraphConceptID',
    'AppliedGraphEdgeID',
    'AppliedNoteID',
    'AppliedSkillID',
    'AppliedEntityID',
    'AppliedRecordID',
] as const;

function isMetadataProvider(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

/** True only inside {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} scoped to this exact `proposalId`. */
export function IsInProposalSettlementScope(proposalId: string | null | undefined): boolean {
    if (!proposalId || proposalId.trim().length === 0) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_SETTLEMENT_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
    );
    return Boolean(frame?.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

/**
 * True only inside {@link GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION} carrying the exact
 * `approvalRequestId` (and matching `targetRecordId === proposalId` on updates, Finding 448).
 */
export function IsInProposalBindApprovalRequestScope(
    approvalRequestId: string | null | undefined,
    proposalId?: string | null,
): boolean {
    if (!approvalRequestId || approvalRequestId.trim().length === 0) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
    );
    if (!frame?.operationToken || !UUIDsEqual(frame.operationToken, approvalRequestId)) {
        return false;
    }
    if (proposalId != null) {
        return Boolean(frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
    }
    return true;
}

/** True only inside {@link GRAPH_PROPOSAL_DETACH_TARGET_OPERATION} scoped to this exact `proposalId` (Findings 455 & 457). */
export function IsInProposalDetachTargetScope(proposalId: string | null | undefined): boolean {
    if (!proposalId || proposalId.trim().length === 0) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_DETACH_TARGET_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
    );
    return Boolean(frame?.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

@RegisterClass(BaseEntity, LEARNING_CYCLE_PROPOSALS_ENTITY)
export class MJAIAgentLearningCycleProposalEntityServer extends MJAIAgentLearningCycleProposalEntity {
    private _lastServerScoredSnapshot: ServerScoredProposalSnapshot | null = null;
    private _serverClearedVerification = false;
    private _inSystemUnredactedSave = false;

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Learning Cycle Proposals' has single GUID PK 'ID'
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
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceProposalDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const governanceErrors = await this.evaluateProposalGovernanceErrorsAsync();
        if (governanceErrors.length > 0) {
            result.Errors.push(...governanceErrors);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.IsSaved && this.ContextCurrentUser?.ID && this.GetFieldByName('UserID')) {
            this.UserID = this.ContextCurrentUser.ID;
        }
        if (this.IsSaved && IsProposalRedactedOnLoad(this)) {
            const editErr = CheckRedactedProposalClientEditError(this);
            if (editErr) { return this.refuseOperation('update', editErr.Message); }
            const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            if (!provider) { return this.refuseOperation('update', 'Cannot save redacted proposal without a metadata provider.'); }
            const hydrateErr = await HydrateUnredactedProposalFieldsForSaveAsync(this, provider);
            if (hydrateErr) { return this.refuseOperation('update', hydrateErr); }
            this._inSystemUnredactedSave = true;
            try {
                if (options?.ReplayOnly || options?.SkipAsyncValidation) {
                    const governanceErrors = await this.evaluateProposalGovernanceErrorsAsync();
                    if (governanceErrors.length > 0) { return this.refuseOperation('update', governanceErrors[0].Message); }
                }
                const saved = await super.Save(options);
                if (saved) {
                    this._serverClearedVerification = false;
                }
                return saved;
            } finally {
                this._inSystemUnredactedSave = false;
                ReapplyRestrictedContradictionProposalRedaction(this);
            }
        }
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const governanceErrors = await this.evaluateProposalGovernanceErrorsAsync();
            if (governanceErrors.length > 0) { return this.refuseOperation(this.IsSaved ? 'update' : 'create', governanceErrors[0].Message); }
        }
        const saved = await super.Save(options);
        if (saved) {
            this._serverClearedVerification = false;
        }
        return saved;
    }

    /** Finding 451: proposals are an immutable governance audit ledger and cannot be deleted. */
    public override async Delete(_options?: EntityDeleteOptions): Promise<boolean> {
        return this.refuseOperation(
            'delete',
            'MJ: AI Agent Learning Cycle Proposals is an immutable governance audit ledger and cannot be deleted.',
        );
    }

    private async evaluateProposalGovernanceErrorsAsync(): Promise<ValidationErrorInfo[]> {
        const errors: ValidationErrorInfo[] = [];

        if (IsSetByTransactionVariable(this, ['Status', 'UserID', 'ApprovalRequestID', 'ClaimHash', 'SamplerStrategy'])) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    'Status, UserID, ApprovalRequestID, ClaimHash, and SamplerStrategy on MJ: AI Agent Learning Cycle Proposals cannot be bound via transaction variables.',
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }
        const serverOnlyTxErr = CheckServerOnlyProposalTxVars(this);
        if (serverOnlyTxErr) {
            errors.push(serverOnlyTxErr);
            return errors;
        }

        if (!this.IsSaved) {
            return this.evaluateCreateGovernanceErrorsAsync(errors);
        }

        return this.evaluateUpdateGovernanceErrorsAsync(errors);
    }

    private async evaluateCreateGovernanceErrorsAsync(errors: ValidationErrorInfo[]): Promise<ValidationErrorInfo[]> {
        // Finding 449: on create, require authenticated ContextCurrentUser and ALWAYS stamp UserID from it.
        if (!this.ContextCurrentUser?.ID) {
            errors.push(
                new ValidationErrorInfo(
                    'UserID',
                    'Creating a learning cycle proposal requires an authenticated ContextCurrentUser.',
                    this.UserID,
                    ValidationErrorType.Failure,
                ),
            );
        } else if (this.GetFieldByName('UserID')) {
            this.UserID = this.ContextCurrentUser.ID;
        }

        const effectiveStatus: ProposalStatus = this.Status ?? 'Draft';
        if (!ALLOWED_CREATE_STATUSES.has(effectiveStatus)) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    `New learning cycle proposals may only be created in "Draft" or "Awaiting Approval" status (got "${effectiveStatus}").`,
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
        }

        // Findings 589 & 624: refuse client-supplied server-only columns and payload-only concept targets.
        const serverOnlyCreateErrors = ValidateCreateServerOnlyProposalFields(this, this._lastServerScoredSnapshot);
        if (serverOnlyCreateErrors.length > 0) {
            errors.push(...serverOnlyCreateErrors);
        }
        const targetConceptErr = CheckRequiredRelationalConceptTarget(this);
        if (targetConceptErr) {
            errors.push(targetConceptErr);
        }

        // Findings 448 & 496: creating with a non-null ApprovalRequestID is allowed ONLY inside the
        // server bind scope AND only when the target MJ: AI Agent Requests row exists, is 'Requested',
        // and carries a Canon proposal review request type.
        const nextApprovalReqId = this.ApprovalRequestID?.trim() ?? '';
        if (nextApprovalReqId.length > 0) {
            if (!IsInProposalBindApprovalRequestScope(nextApprovalReqId)) {
                errors.push(
                    new ValidationErrorInfo(
                        'ApprovalRequestID',
                        'ApprovalRequestID on MJ: AI Agent Learning Cycle Proposals may only be set inside the server review-request creation transaction.',
                        this.ApprovalRequestID,
                        ValidationErrorType.Failure,
                    ),
                );
            } else {
                const requestError = await this.verifyBindApprovalRequestAsync(nextApprovalReqId);
                if (requestError) {
                    errors.push(requestError);
                }
            }
        }

        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const graphResolution = await this.resolveAndValidateTargetGraphIdAsync();
        if (graphResolution.error) {
            errors.push(graphResolution.error);
            return errors;
        }
        const derivedGraphId = graphResolution.graphId;

        // Findings 478 & 500: stamp PrimaryScopeEntityID/PrimaryScopeRecordID from the authoritative
        // graph ID when unset so graph Approve holders never lose visibility if the target is later deleted/retracted.
        if (
            derivedGraphId &&
            (!this.PrimaryScopeEntityID || !this.PrimaryScopeRecordID)
        ) {
            const graphsEntityId = provider?.EntityByName?.('MJ: Graphs')?.ID ?? null;
            if (graphsEntityId && this.GetFieldByName('PrimaryScopeEntityID') && this.GetFieldByName('PrimaryScopeRecordID')) {
                this.PrimaryScopeEntityID = graphsEntityId;
                this.PrimaryScopeRecordID = derivedGraphId;
            }
        }

        // Finding 463: always derive ClaimHash on the server (never trust caller-supplied ClaimHash)
        // and enforce D68 rejected-proposal deduplication when canonical claim fields are present.
        const claimHashError = await this.recomputeClaimHashAndCheckD68Async(derivedGraphId);
        if (claimHashError) {
            errors.push(claimHashError);
        }

        // Findings 622 & 636: EVERY created proposal MUST carry computed D29 scores, source trust,
        // distinct-user count, and D61 PromotionRoute; refuse creating unbacked EmployeeStatement
        // proposals directly in 'Awaiting Approval'.
        if (errors.length === 0 && !IsInProposalScoreStampScope(null, this.ContextCurrentUser) && this.ProposalType) {
            const scored = await ComputeAndStampServerScoreAsync(this, derivedGraphId, provider);
            if (scored.Error) {
                errors.push(scored.Error);
            } else {
                this._lastServerScoredSnapshot = scored.Snapshot;
                if (effectiveStatus === 'Awaiting Approval' && scored.D61Policy && !scored.D61Policy.EligibleForApprovalOffering) {
                    errors.push(
                        new ValidationErrorInfo('Status', scored.D61Policy.OfferingReason, this.Status, ValidationErrorType.Failure),
                    );
                }
            }
        }

        return errors;
    }

    private async evaluateUpdateGovernanceErrorsAsync(errors: ValidationErrorInfo[]): Promise<ValidationErrorInfo[]> {
        if (IsProposalRedactedOnLoad(this) && !this._inSystemUnredactedSave) {
            const redactedEditErr = CheckRedactedProposalClientEditError(this);
            if (redactedEditErr) { errors.push(redactedEditErr); return errors; }
        }
        const inSettlement = IsInProposalSettlementScope(this.ID);
        const inWithdraw = IsInProposalWithdrawScope(this.ID);
        const inDetachTarget = IsInProposalDetachTargetScope(this.ID);
        const inScoreStamp = IsInProposalScoreStampScope(this.ID, this.ContextCurrentUser);

        const serverFieldCheck = ValidateUpdateServerOnlyProposalFields(
            this,
            inSettlement,
            this._lastServerScoredSnapshot,
            this._serverClearedVerification,
        );
        if (serverFieldCheck.Errors.length > 0) {
            errors.push(...serverFieldCheck.Errors);
            return errors;
        }
        const statusField = this.GetFieldByName('Status');
        const storedStatus = statusField?.Dirty
            ? ((statusField.OldValue as ProposalStatus | null | undefined) ?? null)
            : ((statusField?.OldValue as ProposalStatus | null | undefined) ?? this.Status ?? null);
        const nextStatus = this.Status;
        const statusChanged = Boolean(statusField?.Dirty) && storedStatus !== nextStatus;

        const immutableCheck = await this.validateImmutableUpdateFieldsAsync(storedStatus, inSettlement, inWithdraw, inDetachTarget);
        if (immutableCheck.error) {
            errors.push(immutableCheck.error);
            return errors;
        }
        const approvalBindErr = await this.validateApprovalRequestBindingUpdateAsync();
        if (approvalBindErr) {
            errors.push(approvalBindErr);
            return errors;
        }
        if (inDetachTarget && IsPureTargetDetachUpdate(this)) {
            return errors;
        }

        const transitionErr = this.validateTerminalAndSettlementStatusTransition(storedStatus, nextStatus, statusChanged, inSettlement, inWithdraw);
        if (transitionErr) {
            errors.push(transitionErr);
            return errors;
        }
        const anyScoreFieldDirty = PROPOSAL_SCORE_SERVER_ONLY_FIELDS.some((f) => this.GetFieldByName(f)?.Dirty === true);
        if (!statusChanged && (serverFieldCheck.IsPureAuthorizedAIReviewUpdate || serverFieldCheck.IsPureAuthorizedReviewResetUpdate)) {
            if (storedStatus !== 'Awaiting Approval') {
                errors.push(
                    new ValidationErrorInfo(
                        'Status',
                        `AI review fields may only be stamped or reset while Status is 'Awaiting Approval' (stored status: '${storedStatus ?? ''}').`,
                        this.Status,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }
            const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            const dbStampErr = await ValidateAuthoritativeAIReviewStampInDbAsync(this, provider);
            if (dbStampErr) {
                errors.push(dbStampErr);
                return errors;
            }
            return errors;
        }
        if (
            !statusChanged &&
            ((inScoreStamp && anyScoreFieldDirty && IsPureScoreStampUpdate(this)) ||
                serverFieldCheck.IsPureAuthorizedOverruleUpdate ||
                serverFieldCheck.IsPureAuthorizedVerificationUpdate)
        ) {
            return errors;
        }

        const openApprovalErrs = this.evaluateOpenApprovalUpdateErrors(storedStatus, nextStatus, statusChanged, inSettlement, inWithdraw);
        if (openApprovalErrs !== null) {
            errors.push(...openApprovalErrs);
            return errors;
        }
        await this.evaluateDraftMutationAndSubmitAsync(
            storedStatus,
            nextStatus,
            statusChanged,
            inSettlement,
            inWithdraw,
            immutableCheck.cachedGraphResolution,
            errors,
        );
        return errors;
    }

    private async validateImmutableUpdateFieldsAsync(
        storedStatus: ProposalStatus | null,
        inSettlement: boolean,
        inWithdraw: boolean,
        inDetachTarget: boolean,
    ): Promise<{ readonly error: ValidationErrorInfo | null; readonly cachedGraphResolution: TargetGraphResolution | null }> {
        const userIdField = this.GetFieldByName('UserID');
        if (userIdField?.Dirty) {
            const oldUser = typeof userIdField.OldValue === 'string' ? userIdField.OldValue : null;
            const nextUser = this.UserID ?? null;
            if (!(oldUser != null && nextUser != null && UUIDsEqual(oldUser, nextUser))) {
                return {
                    error: new ValidationErrorInfo(
                        'UserID',
                        'UserID (proposer) on MJ: AI Agent Learning Cycle Proposals cannot be changed after creation.',
                        this.UserID,
                        ValidationErrorType.Failure,
                    ),
                    cachedGraphResolution: null,
                };
            }
        }
        let cachedGraphResolution: TargetGraphResolution | null = null;
        const claimHashField = this.GetFieldByName('ClaimHash');
        if (claimHashField?.Dirty && claimHashField.OldValue !== this.ClaimHash) {
            let matchesRecomputedDraftHash = false;
            if (storedStatus === 'Draft' && !inSettlement && !inWithdraw && !inDetachTarget) {
                cachedGraphResolution = await this.resolveAndValidateTargetGraphIdAsync();
                if (!cachedGraphResolution.error) {
                    const expectedHash = await this.computeCanonicalClaimHashAsync(cachedGraphResolution.graphId);
                    matchesRecomputedDraftHash = expectedHash !== null && this.ClaimHash === expectedHash;
                }
            }
            if (!matchesRecomputedDraftHash) {
                return {
                    error: new ValidationErrorInfo(
                        'ClaimHash',
                        'ClaimHash on MJ: AI Agent Learning Cycle Proposals is server-derived and cannot be modified directly.',
                        this.ClaimHash,
                        ValidationErrorType.Failure,
                    ),
                    cachedGraphResolution,
                };
            }
        }
        return { error: null, cachedGraphResolution };
    }

    private async validateApprovalRequestBindingUpdateAsync(): Promise<ValidationErrorInfo | null> {
        const approvalReqField = this.GetFieldByName('ApprovalRequestID');
        if (!approvalReqField?.Dirty) {
            return null;
        }
        const oldReqId =
            typeof approvalReqField.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0
                ? approvalReqField.OldValue
                : null;
        const nextReqId = this.ApprovalRequestID?.trim() || null;
        const validInitialBind =
            oldReqId === null && nextReqId !== null && IsInProposalBindApprovalRequestScope(nextReqId, this.ID);
        if (!validInitialBind) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                'ApprovalRequestID may only be linked once inside the server review-request creation transaction and cannot be changed or cleared.',
                this.ApprovalRequestID,
                ValidationErrorType.Failure,
            );
        }
        return this.verifyBindApprovalRequestAsync(nextReqId);
    }

    private validateTerminalAndSettlementStatusTransition(
        storedStatus: ProposalStatus | null,
        nextStatus: ProposalStatus | null | undefined,
        statusChanged: boolean,
        inSettlement: boolean,
        inWithdraw: boolean,
    ): ValidationErrorInfo | null {
        if (inSettlement && (storedStatus !== 'Awaiting Approval' || !nextStatus || !SETTLEMENT_ONLY_STATUSES.has(nextStatus))) {
            return new ValidationErrorInfo(
                'Status',
                `Proposal settlement only permits transitions from "Awaiting Approval" to "Applied" or "Rejected" (got "${storedStatus ?? ''}" -> "${nextStatus ?? ''}").`,
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        if (nextStatus != null && SETTLEMENT_ONLY_STATUSES.has(nextStatus) && statusChanged && !inSettlement) {
            return new ValidationErrorInfo(
                'Status',
                `Proposal status "${nextStatus}" may only be written through synchronous Canon proposal settlement.`,
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        if (nextStatus === 'Rolled Back' && statusChanged && !inWithdraw) {
            return new ValidationErrorInfo(
                'Status',
                'Proposal status "Rolled Back" may only be written through the server proposal withdrawal/retraction scope.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        if (storedStatus != null && TERMINAL_STATUSES.has(storedStatus)) {
            return new ValidationErrorInfo(
                'Status',
                `Proposal is already in terminal status "${storedStatus}" and cannot be modified.`,
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private evaluateOpenApprovalUpdateErrors(
        storedStatus: ProposalStatus | null,
        nextStatus: ProposalStatus | null | undefined,
        statusChanged: boolean,
        inSettlement: boolean,
        inWithdraw: boolean,
    ): ValidationErrorInfo[] | null {
        const approvalReqField = this.GetFieldByName('ApprovalRequestID');
        const storedApprovalReqId = approvalReqField?.Dirty
            ? (typeof approvalReqField.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0 ? approvalReqField.OldValue : null)
            : (typeof approvalReqField?.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0
                  ? approvalReqField.OldValue
                  : (this.ApprovalRequestID?.trim() || null));
        if (!(storedStatus === 'Awaiting Approval' || storedApprovalReqId !== null) || inSettlement) {
            return null;
        }
        const errs: ValidationErrorInfo[] = [];
        if (statusChanged && !(inWithdraw && nextStatus === 'Rolled Back')) {
            errs.push(
                new ValidationErrorInfo(
                    'Status',
                    `Cannot change status from "${storedStatus ?? ''}" to "${nextStatus ?? ''}" while an approval request is open; settle or withdraw the request instead.`,
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errs;
        }
        if (IsSetByTransactionVariable(this, [...PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL])) {
            errs.push(
                new ValidationErrorInfo(
                    'ProposedPayload',
                    'Proposal payload and target fields cannot be bound via transaction variables while Awaiting Approval.',
                    this.ProposedPayload,
                    ValidationErrorType.Failure,
                ),
            );
            return errs;
        }
        for (const fieldName of PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL) {
            const field = this.GetFieldByName(fieldName);
            if (!field?.Dirty || (inWithdraw && DETACHABLE_TARGET_FIELDS.has(fieldName) && field.Value == null)) {
                continue;
            }
            errs.push(
                new ValidationErrorInfo(
                    fieldName,
                    `Field "${fieldName}" is frozen while the proposal is Awaiting Approval.`,
                    field.Value,
                    ValidationErrorType.Failure,
                ),
            );
        }
        return errs;
    }

    private async evaluateDraftMutationAndSubmitAsync(
        storedStatus: ProposalStatus | null,
        nextStatus: ProposalStatus | null | undefined,
        statusChanged: boolean,
        inSettlement: boolean,
        inWithdraw: boolean,
        cachedGraphResolution: TargetGraphResolution | null,
        errors: ValidationErrorInfo[],
    ): Promise<void> {
        const scopeOrTargetDirty = [
            'TargetAgentID',
            'CompanyID',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
            'AppliedNoteID',
            'ProposedPayload',
            'EvidenceSummary',
        ].some((f) => this.GetFieldByName(f)?.Dirty === true);
        const claimFieldDirty = [
            'ProposalType',
            'ProblemKey',
            'Claim',
            'TargetAgentID',
            'CompanyID',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
            'AppliedNoteID',
        ].some((f) => this.GetFieldByName(f)?.Dirty === true);
        const verificationFingerprintFieldDirty = [
            'Title',
            'Rationale',
            'TestablePrediction',
            'SecondaryScopes',
            'AppliedSkillID',
            'AppliedEntityID',
            'AppliedRecordID',
        ].some((f) => this.GetFieldByName(f)?.Dirty === true);
        const scoreFieldDirty = PROPOSAL_SCORE_RELEVANT_DRAFT_FIELDS.some((f) => this.GetFieldByName(f)?.Dirty === true);
        const leavingDraft = storedStatus === 'Draft' && statusChanged && nextStatus !== 'Draft';
        if (!(scopeOrTargetDirty || claimFieldDirty || verificationFingerprintFieldDirty || scoreFieldDirty || leavingDraft) || inSettlement || inWithdraw) {
            return;
        }
        // Astra R15-H11 + Opus R16-H1: Editing any fingerprint-relevant field on a verified Draft
        // resets non-default verification fields to their exact SQL schema defaults (1, false,
        // 'None', 0, 0, 0 for NOT NULL columns; null for nullable columns) BEFORE D29 rescoring so
        // stale ReplayWinDelta or falsifier verdicts never carry forward on SQL Server OR violate
        // NOT NULL constraints on PostgreSQL. Unverified Drafts already at defaults are untouched.
        if (storedStatus === 'Draft' && (scopeOrTargetDirty || claimFieldDirty || verificationFingerprintFieldDirty)) {
            const hasExistingVerification = PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS.some((f) => {
                const field = this.GetFieldByName(f);
                return field != null && !IsProposalVerificationFieldAtDefault(f, field.Value, true);
            });
            if (hasExistingVerification) {
                for (const fieldName of PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS) {
                    const field = this.GetFieldByName(fieldName);
                    if (field && !IsProposalVerificationFieldAtDefault(fieldName, field.Value, false)) {
                        field.Value = PROPOSAL_VERIFICATION_DEFAULT_VALUES[fieldName];
                    }
                }
                this._serverClearedVerification = true;
            }
        }
        const targetConceptErr = CheckRequiredRelationalConceptTarget(this);
        if (targetConceptErr) {
            errors.push(targetConceptErr);
            return;
        }
        const graphResolution = cachedGraphResolution ?? (await this.resolveAndValidateTargetGraphIdAsync());
        if (graphResolution.error) {
            errors.push(graphResolution.error);
            return;
        }
        const derivedGraphId = graphResolution.graphId;
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (derivedGraphId && (!this.PrimaryScopeEntityID || !this.PrimaryScopeRecordID)) {
            const graphsEntityId = provider?.EntityByName?.('MJ: Graphs')?.ID ?? null;
            if (graphsEntityId && this.GetFieldByName('PrimaryScopeEntityID') && this.GetFieldByName('PrimaryScopeRecordID')) {
                this.PrimaryScopeEntityID = graphsEntityId;
                this.PrimaryScopeRecordID = derivedGraphId;
            }
        }
        if (claimFieldDirty || leavingDraft) {
            const claimHashError = await this.recomputeClaimHashAndCheckD68Async(derivedGraphId);
            if (claimHashError) {
                errors.push(claimHashError);
            }
        }
        // Findings 623, 636, 639 + Astra R15-H11: recompute D29 score (preserving asserted signals) & enforce D61 on Draft edit/submit or verification invalidation.
        if (errors.length === 0 && (scoreFieldDirty || leavingDraft || this._serverClearedVerification) && this.ProposalType) {
            const scored = await ComputeAndStampServerScoreAsync(this, derivedGraphId, provider);
            if (scored.Error) {
                errors.push(scored.Error);
            } else {
                this._lastServerScoredSnapshot = scored.Snapshot;
                if (leavingDraft && nextStatus === 'Awaiting Approval' && scored.D61Policy && !scored.D61Policy.EligibleForApprovalOffering) {
                    errors.push(
                        new ValidationErrorInfo('Status', scored.D61Policy.OfferingReason, this.Status, ValidationErrorType.Failure),
                    );
                }
            }
        }
    }

    private async computeCanonicalClaimHashAsync(derivedGraphId: string | null): Promise<string | null> {
        const proposalType = this.ProposalType;
        const problemKey = this.ProblemKey?.trim() ?? '';
        const claim = this.Claim?.trim() ?? '';
        if (!proposalType || (problemKey.length === 0 && claim.length === 0)) {
            return null;
        }
        const nonGraphScope = BuildCanonProposalClaimHashScope({
            GraphID: derivedGraphId,
            TargetAgentID: this.TargetAgentID,
            CompanyID: this.CompanyID,
            PrimaryScopeEntityID: this.PrimaryScopeEntityID,
            PrimaryScopeRecordID: this.PrimaryScopeRecordID,
        });
        return ComputeCanonProposalClaimHash(proposalType, derivedGraphId, `${problemKey}|${claim}`, nonGraphScope);
    }

    private async recomputeClaimHashAndCheckD68Async(derivedGraphId: string | null): Promise<ValidationErrorInfo | null> {
        const computedHash = await this.computeCanonicalClaimHashAsync(derivedGraphId);
        if (!computedHash) {
            return null;
        }
        if (this.GetFieldByName('ClaimHash')) {
            this.ClaimHash = computedHash;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider && this.ContextCurrentUser) {
            // D68 duplicate rejection check (Finding 1244 + Opus R3-L4): check canonical scoped hash
            // AND legacy unscoped non-graph hash so prior rejections stay suppressed after scope expansion.
            let alreadyRejected = await HasRejectedProposalWithClaimHash(computedHash, this.ContextCurrentUser, provider);
            if (!alreadyRejected && !derivedGraphId && this.ProposalType) {
                const legacyHash = await ComputeCanonProposalClaimHash(
                    this.ProposalType,
                    null,
                    `${this.ProblemKey?.trim() ?? ''}|${this.Claim?.trim() ?? ''}`,
                );
                if (legacyHash !== computedHash) {
                    alreadyRejected = await HasRejectedProposalWithClaimHash(legacyHash, this.ContextCurrentUser, provider);
                }
            }
            if (alreadyRejected) {
                return new ValidationErrorInfo(
                    'ClaimHash',
                    `D68 duplicate rejection: a proposal with ClaimHash '${computedHash}' was previously Rejected and cannot be proposed again.`,
                    computedHash,
                    ValidationErrorType.Failure,
                );
            }
        }
        return null;
    }

    /**
     * Findings 496 & 501: verifies that `approvalRequestId` matches the exact request ID created
     * by the Canon proposal ledger in the active transaction scope AND references an existing
     * `MJ: AI Agent Requests` row in `'Requested'` status carrying a Canon proposal review request type.
     */
    private async verifyBindApprovalRequestAsync(approvalRequestId: string): Promise<ValidationErrorInfo | null> {
        const expectedRequestId = GetActiveLedgerCreatedApprovalRequestID();
        if (!expectedRequestId || !UUIDsEqual(approvalRequestId, expectedRequestId)) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                `ApprovalRequestID '${approvalRequestId}' does not match the review request created by the Canon proposal ledger in this transaction scope.`,
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (!provider) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                'Unable to verify ApprovalRequestID against MJ: AI Agent Requests without a metadata provider.',
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        let readUser = UserCache.Instance.GetSystemUser() ?? this.ContextCurrentUser ?? null;
        if (!readUser) {
            try {
                readUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(
                    `MJAIAgentLearningCycleProposalEntityServer.verifyBindApprovalRequestAsync: failed resolving system user: ${msg}`,
                );
                readUser = null;
            }
        }
        if (!readUser) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                'Unable to resolve user context to verify ApprovalRequestID against MJ: AI Agent Requests.',
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        const res = await RunView.FromMetadataProvider(provider).RunView<
            Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'RequestTypeID' | 'RequestType'>
        >(
            {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'Status', 'RequestTypeID', 'RequestType'],
                ExtraFilter: `[ID] = '${EscapeSQLString(approvalRequestId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        const reqRow = res.Success ? res.Results?.[0] : undefined;
        if (!res.Success || !reqRow) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                `ApprovalRequestID '${approvalRequestId}' does not reference an existing MJ: AI Agent Requests row.`,
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        if (reqRow.Status !== 'Requested') {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                `ApprovalRequestID '${approvalRequestId}' must reference an open "Requested" review request (found "${reqRow.Status}").`,
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        if (!IsCanonProposalSettlementRequestType(reqRow.RequestType, reqRow.RequestTypeID)) {
            return new ValidationErrorInfo(
                'ApprovalRequestID',
                `ApprovalRequestID '${approvalRequestId}' does not reference a Canon proposal review request type.`,
                approvalRequestId,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    /**
     * Finding 500: loads target concept (`AppliedGraphConceptID`) or edge (`AppliedGraphEdgeID`) FIRST
     * so its stored `GraphID` is authoritative, treats retracted targets (`Deprecated`/`Rejected` concepts,
     * `Rejected` edges) as gone, refuses any mismatch against `PrimaryScope*` or `ProposedPayload.graphId`,
     * and for new graph proposals without a target row verifies the proposer holds `Use` permission on the graph.
     */
    private async resolveAndValidateTargetGraphIdAsync(): Promise<TargetGraphResolution> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const readUser = UserCache.Instance.GetSystemUser() ?? this.ContextCurrentUser ?? null;
        const graphsEntityId = provider?.EntityByName?.('MJ: Graphs')?.ID ?? null;
        const scopeGraphId =
            graphsEntityId &&
            this.PrimaryScopeEntityID &&
            this.PrimaryScopeRecordID &&
            UUIDsEqual(this.PrimaryScopeEntityID, graphsEntityId) &&
            this.PrimaryScopeRecordID.trim().length > 0
                ? this.PrimaryScopeRecordID.trim()
                : null;
        const payloadGraphId = ExtractProposalPayloadGraphId(this.ProposedPayload);

        const hasTargetConcept = Boolean(this.AppliedGraphConceptID && this.AppliedGraphConceptID.trim().length > 0);
        const hasTargetEdge = Boolean(this.AppliedGraphEdgeID && this.AppliedGraphEdgeID.trim().length > 0);

        if (hasTargetConcept || hasTargetEdge) {
            if (!provider || !readUser || typeof provider.GetEntityObject !== 'function') {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        hasTargetConcept ? 'AppliedGraphConceptID' : 'AppliedGraphEdgeID',
                        'Unable to verify target concept/edge GraphID without a metadata provider and user context.',
                        hasTargetConcept ? this.AppliedGraphConceptID : this.AppliedGraphEdgeID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
            let conceptGraphId: string | null = null;
            let edgeGraphId: string | null = null;

            if (hasTargetConcept) {
                const conceptId = this.AppliedGraphConceptID!.trim();
                const concept = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', readUser);
                const loaded = await concept.InnerLoad(CompositeKey.FromID(conceptId)); // first-pk-ok: single PK ID
                if (!loaded || !concept.GraphID || (concept.Status != null && RETRACTED_CONCEPT_STATUSES.has(concept.Status))) {
                    return {
                        graphId: null,
                        error: new ValidationErrorInfo(
                            'AppliedGraphConceptID',
                            `Target concept '${conceptId}' could not be loaded, is unscoped, or is retracted.`,
                            this.AppliedGraphConceptID,
                            ValidationErrorType.Failure,
                        ),
                    };
                }
                conceptGraphId = concept.GraphID;
            }
            if (hasTargetEdge) {
                const edgeId = this.AppliedGraphEdgeID!.trim();
                const edge = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', readUser);
                const loaded = await edge.InnerLoad(CompositeKey.FromID(edgeId)); // first-pk-ok: single PK ID
                if (!loaded || !edge.GraphID || (edge.Status != null && RETRACTED_EDGE_STATUSES.has(edge.Status))) {
                    return {
                        graphId: null,
                        error: new ValidationErrorInfo(
                            'AppliedGraphEdgeID',
                            `Target edge '${edgeId}' could not be loaded, is unscoped, or is retracted.`,
                            this.AppliedGraphEdgeID,
                            ValidationErrorType.Failure,
                        ),
                    };
                }
                edgeGraphId = edge.GraphID;
            }
            const failGraph = (field: string, msg: string, val: unknown): TargetGraphResolution => ({
                graphId: null,
                error: new ValidationErrorInfo(field, msg, val, ValidationErrorType.Failure),
            });
            if (conceptGraphId && edgeGraphId && !UUIDsEqual(conceptGraphId, edgeGraphId)) {
                return failGraph(
                    'AppliedGraphEdgeID',
                    `Target concept graph '${conceptGraphId}' conflicts with target edge graph '${edgeGraphId}'.`,
                    this.AppliedGraphEdgeID,
                );
            }
            const authoritativeGraphId = conceptGraphId ?? edgeGraphId!;
            if (graphsEntityId && this.PrimaryScopeEntityID && !UUIDsEqual(this.PrimaryScopeEntityID, graphsEntityId)) {
                return failGraph(
                    'PrimaryScopeEntityID',
                    `PrimaryScopeEntityID '${this.PrimaryScopeEntityID}' must target MJ: Graphs when referencing a graph concept or edge.`,
                    this.PrimaryScopeEntityID,
                );
            }
            if (scopeGraphId && !UUIDsEqual(scopeGraphId, authoritativeGraphId)) {
                return failGraph(
                    'PrimaryScopeRecordID',
                    `PrimaryScopeRecordID '${scopeGraphId}' does not match the target record's authoritative graph '${authoritativeGraphId}'.`,
                    this.PrimaryScopeRecordID,
                );
            }
            if (payloadGraphId && !UUIDsEqual(payloadGraphId, authoritativeGraphId)) {
                return failGraph(
                    'ProposedPayload',
                    `ProposedPayload graphId '${payloadGraphId}' does not match the target record's authoritative graph '${authoritativeGraphId}'.`,
                    this.ProposedPayload,
                );
            }
            return { graphId: authoritativeGraphId, error: null };
        }

        if (scopeGraphId && payloadGraphId && !UUIDsEqual(scopeGraphId, payloadGraphId)) {
            return {
                graphId: null,
                error: new ValidationErrorInfo(
                    'PrimaryScopeRecordID',
                    `PrimaryScopeRecordID '${scopeGraphId}' conflicts with ProposedPayload graphId '${payloadGraphId}'.`,
                    this.PrimaryScopeRecordID,
                    ValidationErrorType.Failure,
                ),
            };
        }
        const candidateGraphId = scopeGraphId ?? payloadGraphId ?? null;
        if (candidateGraphId) {
            if (!provider || !this.ContextCurrentUser) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'PrimaryScopeRecordID',
                        'Unable to verify proposer Use permission on target graph without provider and user context.',
                        this.PrimaryScopeRecordID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
            const canUse = await GraphEngine.Instance.CanUserUseGraph(this.ContextCurrentUser, candidateGraphId, provider);
            if (!canUse) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'PrimaryScopeRecordID',
                        `User '${this.ContextCurrentUser.Name || this.ContextCurrentUser.ID}' lacks Use permission on graph '${candidateGraphId}'.`,
                        this.PrimaryScopeRecordID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
        }
        return { graphId: candidateGraphId, error: null };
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
}
