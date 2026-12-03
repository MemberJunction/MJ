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
    LogError,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_REQUESTS_ENTITY,
    ComputeCanonProposalClaimHash,
    GetActiveLedgerCreatedApprovalRequestID,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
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
    EnforceProposalDirectLoadVisibility,
    EnsureCanonProposalAndContextReadHooksRegistered,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
} from './CanonProposalAndContextReadSecurityHooks';
import {
    CheckRequiredRelationalConceptTarget,
    CheckServerOnlyProposalTxVars,
    ComputeAndStampServerScoreAsync,
    IsInProposalAIReviewStampScope,
    IsInProposalOverruleStampScope,
    IsInProposalScoreStampScope,
    PROPOSAL_SCORE_RELEVANT_DRAFT_FIELDS,
    PROPOSAL_SCORE_SERVER_ONLY_FIELDS,
    ValidateCreateServerOnlyProposalFields,
    ValidateUpdateServerOnlyProposalFields,
    type ServerScoredProposalSnapshot,
} from './canonProposalServerGuards';

export {
    IsInProposalAIReviewStampScope,
    IsInProposalOverruleStampScope,
    IsInProposalScoreStampScope,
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
const PROPOSAL_SCORE_SERVER_ONLY_FIELD_SET: ReadonlySet<string> = new Set(PROPOSAL_SCORE_SERVER_ONLY_FIELDS);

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
    private _lastServerScoredSnapshot: ServerScoredProposalSnapshot | null = null;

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

        // Finding 622: EVERY created proposal MUST carry computed D29 Impact & Confidence scores —
        // if created directly (outside RecordCanonProposal's score frame), compute and stamp them here.
        if (errors.length === 0 && !IsInProposalScoreStampScope(null, this.ContextCurrentUser) && this.ProposalType) {
            const scored = await ComputeAndStampServerScoreAsync(this, derivedGraphId, provider);
            if (scored.Error) {
                errors.push(scored.Error);
            } else {
                this._lastServerScoredSnapshot = scored.Snapshot;
            }
        }

        return errors;
    }

    private async evaluateUpdateGovernanceErrorsAsync(errors: ValidationErrorInfo[]): Promise<ValidationErrorInfo[]> {
        const inSettlement = IsInProposalSettlementScope(this.ID);
        const inWithdraw = IsInProposalWithdrawScope(this.ID);
        const inDetachTarget = IsInProposalDetachTargetScope(this.ID);
        const inScoreStamp = IsInProposalScoreStampScope(this.ID, this.ContextCurrentUser);

        // Finding 589: enforce server-only write scopes across all 14+ computed/reviewer/routing columns at ANY status.
        const serverFieldCheck = ValidateUpdateServerOnlyProposalFields(this, inSettlement, this._lastServerScoredSnapshot);
        if (serverFieldCheck.Errors.length > 0) {
            errors.push(...serverFieldCheck.Errors);
            return errors;
        }
        const anyScoreFieldDirty = PROPOSAL_SCORE_SERVER_ONLY_FIELDS.some((f) => this.GetFieldByName(f)?.Dirty === true);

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

        const statusField = this.GetFieldByName('Status');
        const storedStatus = statusField?.Dirty
            ? ((statusField.OldValue as ProposalStatus | null | undefined) ?? null)
            : ((statusField?.OldValue as ProposalStatus | null | undefined) ?? this.Status ?? null);
        const nextStatus = this.Status;
        const statusChanged = Boolean(statusField?.Dirty) && storedStatus !== nextStatus;

        // Findings 463 & 508: Caller-supplied ClaimHash edits are refused, EXCEPT on a Draft update
        // where this.ClaimHash already equals the server-recomputed hash (e.g. a second ValidateAsync()
        // call during Save() after the first validation pass wrote the recomputed ClaimHash).
        let cachedGraphResolution: TargetGraphResolution | null = null;
        const claimHashField = this.GetFieldByName('ClaimHash');
        if (claimHashField?.Dirty && claimHashField.OldValue !== this.ClaimHash) {
            let matchesRecomputedDraftHash = false;
            if (storedStatus === 'Draft' && !inSettlement && !inWithdraw && !inDetachTarget) {
                cachedGraphResolution = await this.resolveAndValidateTargetGraphIdAsync();
                if (!cachedGraphResolution.error) {
                    const expectedHash = await this.computeCanonicalClaimHashAsync(cachedGraphResolution.graphId);
                    if (expectedHash !== null && this.ClaimHash === expectedHash) {
                        matchesRecomputedDraftHash = true;
                    }
                }
            }
            if (!matchesRecomputedDraftHash) {
                errors.push(
                    new ValidationErrorInfo(
                        'ClaimHash',
                        'ClaimHash on MJ: AI Agent Learning Cycle Proposals is server-derived and cannot be modified directly.',
                        this.ClaimHash,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }
        }

        // Findings 448, 496 & 501: ApprovalRequestID may ONLY transition from null -> existing open Canon
        // review request ID created by the ledger in this tx scope; once bound, never reassigned or cleared.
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
            const requestError = await this.verifyBindApprovalRequestAsync(nextReqId);
            if (requestError) {
                errors.push(requestError);
                return errors;
            }
        }

        // Findings 455 & 457: narrow target-delete detachment clears ONLY AppliedGraphConceptID / AppliedGraphEdgeID
        // to null while keeping the historical proposal row and its Status intact.
        if (inDetachTarget && this.isPureTargetDetachUpdate()) {
            return errors;
        }

        const storedApprovalReqId = approvalReqField?.Dirty
            ? (typeof approvalReqField.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0 ? approvalReqField.OldValue : null)
            : (typeof approvalReqField?.OldValue === 'string' && approvalReqField.OldValue.trim().length > 0
                  ? approvalReqField.OldValue
                  : (this.ApprovalRequestID?.trim() || null));

        // Finding 480: even INSIDE GRAPH_PROPOSAL_SETTLEMENT_OPERATION, ONLY allow transitions whose
        // stored status is 'Awaiting Approval' -> 'Applied' | 'Rejected'. Refuse double settlement
        // ('Applied' -> 'Rejected', 'Applied' -> 'Applied', 'Rejected' -> 'Applied') and 'Draft' -> 'Applied'.
        if (inSettlement) {
            if (storedStatus !== 'Awaiting Approval' || !nextStatus || !SETTLEMENT_ONLY_STATUSES.has(nextStatus)) {
                errors.push(
                    new ValidationErrorInfo(
                        'Status',
                        `Proposal settlement only permits transitions from "Awaiting Approval" to "Applied" or "Rejected" (got "${storedStatus ?? ''}" -> "${nextStatus ?? ''}").`,
                        this.Status,
                        ValidationErrorType.Failure,
                    ),
                );
                return errors;
            }
        }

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
        if (alreadyTerminal) {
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

        // Findings 589 & 626: allow pure server-scoped score/AI-review/overrule updates on non-terminal
        // proposals without relaxing any frozen business fields.
        if (
            !statusChanged &&
            ((inScoreStamp && anyScoreFieldDirty && this.isPureScoreStampUpdate()) ||
                serverFieldCheck.IsPureAuthorizedAIReviewUpdate ||
                serverFieldCheck.IsPureAuthorizedOverruleUpdate)
        ) {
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
            return errors;
        }

        // Findings 481 & 500: on Draft updates, enforce the exact same authoritative target-graph /
        // PrimaryScope* / Use-permission rule whenever scope, target, or payload fields change, AND
        // re-derive ClaimHash + D68 deduplication whenever claim fields change or status leaves 'Draft'.
        const scopeOrTargetDirty = [
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
            'ProposedPayload',
        ].some((f) => this.GetFieldByName(f)?.Dirty === true);
        const claimFieldDirty = [
            'ProposalType',
            'ProblemKey',
            'Claim',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
        ].some((f) => this.GetFieldByName(f)?.Dirty === true);
        const scoreFieldDirty = PROPOSAL_SCORE_RELEVANT_DRAFT_FIELDS.some((f) => this.GetFieldByName(f)?.Dirty === true);
        const leavingDraft = storedStatus === 'Draft' && statusChanged && nextStatus !== 'Draft';
        if ((scopeOrTargetDirty || claimFieldDirty || scoreFieldDirty || leavingDraft) && !inSettlement && !inWithdraw) {
            const targetConceptErr = CheckRequiredRelationalConceptTarget(this);
            if (targetConceptErr) {
                errors.push(targetConceptErr);
                return errors;
            }
            const graphResolution = cachedGraphResolution ?? (await this.resolveAndValidateTargetGraphIdAsync());
            if (graphResolution.error) {
                errors.push(graphResolution.error);
                return errors;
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
            // Finding 623: automatically recompute D29 score on the server whenever a score-relevant
            // Draft field changes or when a Draft is submitted to Awaiting Approval.
            if (errors.length === 0 && (scoreFieldDirty || leavingDraft) && this.ProposalType) {
                const scored = await ComputeAndStampServerScoreAsync(this, derivedGraphId, provider);
                if (scored.Error) {
                    errors.push(scored.Error);
                } else {
                    this._lastServerScoredSnapshot = scored.Snapshot;
                }
            }
        }

        return errors;
    }

    private async computeCanonicalClaimHashAsync(derivedGraphId: string | null): Promise<string | null> {
        const proposalType = this.ProposalType;
        const problemKey = this.ProblemKey?.trim() ?? '';
        const claim = this.Claim?.trim() ?? '';
        if (!proposalType || (problemKey.length === 0 && claim.length === 0)) {
            return null;
        }
        return ComputeCanonProposalClaimHash(proposalType, derivedGraphId, `${problemKey}|${claim}`);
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
            const alreadyRejected = await HasRejectedProposalWithClaimHash(computedHash, this.ContextCurrentUser, provider);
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

    private isPureScoreStampUpdate(): boolean {
        let stampedAtLeastOne = false;
        for (const field of this.Fields) {
            if (!field.Dirty) {
                continue;
            }
            if (!PROPOSAL_SCORE_SERVER_ONLY_FIELD_SET.has(field.Name)) {
                return false;
            }
            stampedAtLeastOne = true;
        }
        return stampedAtLeastOne;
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

    private extractPayloadGraphId(): string | null {
        if (!this.ProposedPayload || this.ProposedPayload.trim().length === 0) {
            return null;
        }
        const parsed = SafeJSONParse<Record<string, string | number | boolean | null | undefined>>(this.ProposedPayload);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        const g1 = typeof parsed.graphId === 'string' && parsed.graphId.trim().length > 0 ? parsed.graphId.trim() : null;
        const g2 = typeof parsed.graphID === 'string' && parsed.graphID.trim().length > 0 ? parsed.graphID.trim() : null;
        return g1 ?? g2;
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
        const payloadGraphId = this.extractPayloadGraphId();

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
            if (conceptGraphId && edgeGraphId && !UUIDsEqual(conceptGraphId, edgeGraphId)) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'AppliedGraphEdgeID',
                        `Target concept graph '${conceptGraphId}' conflicts with target edge graph '${edgeGraphId}'.`,
                        this.AppliedGraphEdgeID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
            const authoritativeGraphId = conceptGraphId ?? edgeGraphId!;
            if (graphsEntityId && this.PrimaryScopeEntityID && !UUIDsEqual(this.PrimaryScopeEntityID, graphsEntityId)) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'PrimaryScopeEntityID',
                        `PrimaryScopeEntityID '${this.PrimaryScopeEntityID}' must target MJ: Graphs when referencing a graph concept or edge.`,
                        this.PrimaryScopeEntityID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
            if (scopeGraphId && !UUIDsEqual(scopeGraphId, authoritativeGraphId)) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'PrimaryScopeRecordID',
                        `PrimaryScopeRecordID '${scopeGraphId}' does not match the target record's authoritative graph '${authoritativeGraphId}'.`,
                        this.PrimaryScopeRecordID,
                        ValidationErrorType.Failure,
                    ),
                };
            }
            if (payloadGraphId && !UUIDsEqual(payloadGraphId, authoritativeGraphId)) {
                return {
                    graphId: null,
                    error: new ValidationErrorInfo(
                        'ProposedPayload',
                        `ProposedPayload graphId '${payloadGraphId}' does not match the target record's authoritative graph '${authoritativeGraphId}'.`,
                        this.ProposedPayload,
                        ValidationErrorType.Failure,
                    ),
                };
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
