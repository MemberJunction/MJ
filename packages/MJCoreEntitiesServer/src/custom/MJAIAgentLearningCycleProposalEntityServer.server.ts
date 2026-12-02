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
 * 7. **Direct-load visibility (`InnerLoad`):** Delegates to {@link EnforceProposalDirectLoadVisibility}.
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
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ComputeCanonProposalClaimHash,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    HasRejectedProposalWithClaimHash,
    MJAIAgentLearningCycleProposalEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    EnforceProposalDirectLoadVisibility,
    EnsureCanonProposalAndContextReadHooksRegistered,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
} from './CanonProposalAndContextReadSecurityHooks';

EnsureCanonProposalAndContextReadHooksRegistered();

type ProposalStatus = MJAIAgentLearningCycleProposalEntity['Status'];

const ALLOWED_CREATE_STATUSES: ReadonlySet<string> = new Set(['Draft', 'Awaiting Approval']);
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['Applied', 'Rejected', 'Rolled Back']);
const SETTLEMENT_ONLY_STATUSES: ReadonlySet<string> = new Set(['Applied', 'Rejected']);
const DETACHABLE_TARGET_FIELDS: ReadonlySet<string> = new Set(['AppliedGraphConceptID', 'AppliedGraphEdgeID']);

/**
 * Business fields frozen while a proposal is `'Awaiting Approval'` / has an open `ApprovalRequestID`
 * (and after settlement) so a proposer can never mutate the payload or target record after a review
 * request has been raised (Findings 421 & 451 / Frozen Test #8).
 */
export const PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL = [
    'ProposalType',
    'Title',
    'Claim',
    'TestablePrediction',
    'ProposedPayload',
    'ClaimHash',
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

/** True only inside {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION} scoped to this exact `proposalId` (Finding 451). */
export function IsInProposalWithdrawScope(proposalId: string | null | undefined): boolean {
    if (!proposalId || proposalId.trim().length === 0) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
    );
    return Boolean(frame?.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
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
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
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
            // Finding 449: stamp UserID from authenticated caller even if validation is bypassed.
            this.UserID = this.ContextCurrentUser.ID;
        }
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const governanceErrors = await this.evaluateProposalGovernanceErrorsAsync();
            if (governanceErrors.length > 0) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', governanceErrors[0].Message);
            }
        }
        return super.Save(options);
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

        if (IsSetByTransactionVariable(this, ['Status', 'UserID', 'ApprovalRequestID', 'ClaimHash'])) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    'Status, UserID, ApprovalRequestID, and ClaimHash on MJ: AI Agent Learning Cycle Proposals cannot be bound via transaction variables.',
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }

        if (!this.IsSaved) {
            return this.evaluateCreateGovernanceErrorsAsync(errors);
        }

        return this.evaluateUpdateGovernanceErrors(errors);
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

        // Finding 448: creating with a non-null ApprovalRequestID is allowed ONLY inside the server bind scope.
        const nextApprovalReqId = this.ApprovalRequestID?.trim() ?? '';
        if (nextApprovalReqId.length > 0 && !IsInProposalBindApprovalRequestScope(nextApprovalReqId)) {
            errors.push(
                new ValidationErrorInfo(
                    'ApprovalRequestID',
                    'ApprovalRequestID on MJ: AI Agent Learning Cycle Proposals may only be set inside the server review-request creation transaction.',
                    this.ApprovalRequestID,
                    ValidationErrorType.Failure,
                ),
            );
        }

        // Finding 463: always derive ClaimHash on the server (never trust caller-supplied ClaimHash)
        // and enforce D68 rejected-proposal deduplication when canonical claim fields are present.
        const proposalType = this.ProposalType;
        const problemKey = this.ProblemKey?.trim() ?? '';
        const claim = this.Claim?.trim() ?? '';
        if (proposalType && (problemKey.length > 0 || claim.length > 0)) {
            const derivedGraphId = await this.deriveServerTargetGraphIdAsync();
            const computedHash = await ComputeCanonProposalClaimHash(proposalType, derivedGraphId, `${problemKey}|${claim}`);
            if (this.GetFieldByName('ClaimHash')) {
                this.ClaimHash = computedHash;
            }
            const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            if (provider && this.ContextCurrentUser) {
                const alreadyRejected = await HasRejectedProposalWithClaimHash(computedHash, this.ContextCurrentUser, provider);
                if (alreadyRejected) {
                    errors.push(
                        new ValidationErrorInfo(
                            'ClaimHash',
                            `D68 duplicate rejection: a proposal with ClaimHash '${computedHash}' was previously Rejected and cannot be proposed again.`,
                            computedHash,
                            ValidationErrorType.Failure,
                        ),
                    );
                }
            }
        }

        return errors;
    }

    private evaluateUpdateGovernanceErrors(errors: ValidationErrorInfo[]): ValidationErrorInfo[] {
        const inSettlement = IsInProposalSettlementScope(this.ID);
        const inWithdraw = IsInProposalWithdrawScope(this.ID);
        const inDetachTarget = IsInProposalDetachTargetScope(this.ID);

        // Finding 449: UserID (proposer) is strictly immutable on update (even inside server scopes).
        const userIdField = this.GetFieldByName('UserID');
        if (userIdField?.Dirty) {
            const oldUser = typeof userIdField.OldValue === 'string' ? userIdField.OldValue : null;
            const nextUser = this.UserID ?? null;
            const unchanged = oldUser != null && nextUser != null && UUIDsEqual(oldUser, nextUser);
            if (!unchanged) {
                errors.push(
                    new ValidationErrorInfo(
                        'UserID',
                        'UserID (proposer) on MJ: AI Agent Learning Cycle Proposals cannot be changed after creation.',
                        this.UserID,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }
        }

        // Finding 463: ClaimHash is immutable after creation.
        const claimHashField = this.GetFieldByName('ClaimHash');
        if (claimHashField?.Dirty && claimHashField.OldValue !== this.ClaimHash) {
            errors.push(
                new ValidationErrorInfo(
                    'ClaimHash',
                    'ClaimHash on MJ: AI Agent Learning Cycle Proposals is server-derived and cannot be modified after creation.',
                    this.ClaimHash,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }

        // Finding 448: ApprovalRequestID may ONLY transition from null -> requestID inside the bind scope;
        // once bound, it can never be reassigned or cleared.
        const approvalReqField = this.GetFieldByName('ApprovalRequestID');
        if (approvalReqField?.Dirty) {
            const oldReqId = typeof approvalReqField.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0
                ? approvalReqField.OldValue
                : null;
            const nextReqId = this.ApprovalRequestID?.trim() || null;
            const validInitialBind =
                oldReqId === null &&
                nextReqId !== null &&
                IsInProposalBindApprovalRequestScope(nextReqId, this.ID);
            if (!validInitialBind) {
                errors.push(
                    new ValidationErrorInfo(
                        'ApprovalRequestID',
                        'ApprovalRequestID may only be linked once inside the server review-request creation transaction and cannot be changed or cleared.',
                        this.ApprovalRequestID,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }
        }

        // Findings 455 & 457: narrow target-delete detachment clears ONLY AppliedGraphConceptID / AppliedGraphEdgeID
        // to null while keeping the historical proposal row and its Status intact.
        if (inDetachTarget && this.isPureTargetDetachUpdate()) {
            return errors;
        }

        const statusField = this.GetFieldByName('Status');
        const storedStatus = statusField?.Dirty
            ? ((statusField.OldValue as ProposalStatus | null | undefined) ?? null)
            : ((statusField?.OldValue as ProposalStatus | null | undefined) ?? this.Status ?? null);
        const nextStatus = this.Status;
        const statusChanged = Boolean(statusField?.Dirty) && storedStatus !== nextStatus;

        const storedApprovalReqId = approvalReqField?.Dirty
            ? (typeof approvalReqField.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0 ? approvalReqField.OldValue : null)
            : (typeof approvalReqField?.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0
                  ? approvalReqField.OldValue
                  : (this.ApprovalRequestID?.trim() || null));

        // Rule 1: Terminal statuses (Applied, Rejected, Rolled Back) cannot be entered or mutated outside their server scopes.
        const enteringSettlementStatus = nextStatus != null && SETTLEMENT_ONLY_STATUSES.has(nextStatus) && statusChanged;
        const enteringRolledBack = nextStatus === 'Rolled Back' && statusChanged;
        const alreadyTerminal = storedStatus != null && TERMINAL_STATUSES.has(storedStatus);
        if (enteringSettlementStatus && !inSettlement) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    `Proposal status "${nextStatus}" may only be written through synchronous Canon proposal settlement.`,
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }
        if (enteringRolledBack && !inWithdraw) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    'Proposal status "Rolled Back" may only be written through the server proposal withdrawal/retraction scope.',
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }
        if (alreadyTerminal && !inSettlement) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    `Proposal is already in terminal status "${storedStatus}" and cannot be modified.`,
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }

        // Rule 2 (Finding 451): While stored status is Awaiting Approval OR an ApprovalRequestID is open,
        // refuse EVERY status change (including Awaiting Approval -> Draft) and freeze all payload/target
        // fields except through settlement (Applied/Rejected) or explicit server withdraw (Rolled Back).
        const hasOpenApproval = storedStatus === 'Awaiting Approval' || storedApprovalReqId !== null;
        if (hasOpenApproval && !inSettlement) {
            if (statusChanged) {
                const allowedWithdraw = inWithdraw && nextStatus === 'Rolled Back';
                if (!allowedWithdraw) {
                    errors.push(
                        new ValidationErrorInfo(
                            'Status',
                            `Cannot change status from "${storedStatus ?? ''}" to "${nextStatus ?? ''}" while an approval request is open; settle or withdraw the request instead.`,
                            this.Status,
                            ValidationErrorType.Failure,
                        ),
                    );
                    return errors;
                }
            }

            if (IsSetByTransactionVariable(this, [...PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL])) {
                errors.push(
                    new ValidationErrorInfo(
                        'ProposedPayload',
                        'Proposal payload and target fields cannot be bound via transaction variables while Awaiting Approval.',
                        this.ProposedPayload,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }

            for (const fieldName of PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL) {
                const field = this.GetFieldByName(fieldName);
                if (!field?.Dirty) {
                    continue;
                }
                // Inside withdraw/retraction, allow clearing AppliedGraphConceptID/AppliedGraphEdgeID to null.
                if (inWithdraw && DETACHABLE_TARGET_FIELDS.has(fieldName) && field.Value == null) {
                    continue;
                }
                errors.push(
                    new ValidationErrorInfo(
                        fieldName,
                        `Field "${fieldName}" is frozen while the proposal is Awaiting Approval.`,
                        field.Value,
                        ValidationErrorType.Failure,
                    ),
                );
            }
        }

        return errors;
    }

    private isPureTargetDetachUpdate(): boolean {
        let detachedAtLeastOne = false;
        for (const field of this.Fields) {
            if (!field.Dirty) {
                continue;
            }
            if (!DETACHABLE_TARGET_FIELDS.has(field.Name)) {
                return false;
            }
            if (field.Value != null) {
                return false;
            }
            detachedAtLeastOne = true;
        }
        return detachedAtLeastOne;
    }

    private async deriveServerTargetGraphIdAsync(): Promise<string | null> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const readUser = UserCache.Instance.GetSystemUser() ?? this.ContextCurrentUser;
        if (provider && readUser) {
            if (this.AppliedGraphConceptID && typeof provider.GetEntityObject === 'function') {
                const concept = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', readUser);
                if (await concept.InnerLoad(CompositeKey.FromID(this.AppliedGraphConceptID))) { // first-pk-ok: single PK ID
                    return concept.GraphID ?? null;
                }
            }
            if (this.AppliedGraphEdgeID && typeof provider.GetEntityObject === 'function') {
                const edge = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', readUser);
                if (await edge.InnerLoad(CompositeKey.FromID(this.AppliedGraphEdgeID))) { // first-pk-ok: single PK ID
                    return edge.GraphID ?? null;
                }
            }
            const graphsEntityId = provider.EntityByName?.('MJ: Graphs')?.ID;
            if (
                graphsEntityId &&
                this.PrimaryScopeEntityID &&
                this.PrimaryScopeRecordID &&
                UUIDsEqual(this.PrimaryScopeEntityID, graphsEntityId)
            ) {
                return this.PrimaryScopeRecordID;
            }
        }
        return null;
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
