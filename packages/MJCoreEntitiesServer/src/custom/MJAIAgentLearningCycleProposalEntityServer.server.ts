/**
 * @fileoverview Server-side entity subclass for `MJ: AI Agent Learning Cycle Proposals`
 * enforcing Frozen Test #8 at the entity layer (Finding 421) and direct-load visibility
 * (Findings 417 & 429):
 *
 * 1. **Create status gate:** A new proposal may only be created with `Status` `'Draft'` or
 *    `'Awaiting Approval'` (or omitted/null, using DB default `'Draft'`). Creating directly as
 *    `'Applied'`, `'Rejected'`, `'Superseded'`, `'Expired'`, or `'In Review'` is refused.
 * 2. **Frozen fields while `Awaiting Approval`:** Once a proposal's stored status is
 *    `'Awaiting Approval'`, its payload, claim, title, type, and target record/concept/edge IDs
 *    cannot be modified — preventing post-request bait-and-switch before a steward decides.
 *    (Stamping `ApprovalRequestID` once from `null` to a request ID during creation is permitted.)
 * 3. **Settlement-only terminal transitions:** Transitioning `Status` to `'Applied'` or `'Rejected'`
 *    (or modifying an already `'Applied'`/`'Rejected'` proposal) is permitted ONLY inside the
 *    server-only {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} scope narrowed to this exact
 *    `proposal.ID` (`ServerOperationScopeFrame.targetRecordId`).
 * 4. **Transaction-variable hardening:** Refuses `'Use'` transaction variables bound to `Status`
 *    or any frozen proposal field.
 * 5. **Direct-load visibility (`InnerLoad`):** Delegates to {@link EnforceProposalDirectLoadVisibility}.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntitySaveOptions,
    IMetadataProvider,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    EnforceProposalDirectLoadVisibility,
    EnsureCanonProposalAndContextReadHooksRegistered,
    LEARNING_CYCLE_PROPOSALS_ENTITY,
} from './CanonProposalAndContextReadSecurityHooks';

EnsureCanonProposalAndContextReadHooksRegistered();

type ProposalStatus = MJAIAgentLearningCycleProposalEntity['Status'];

const ALLOWED_CREATE_STATUSES: ReadonlySet<string> = new Set(['Draft', 'Awaiting Approval']);
const SETTLEMENT_ONLY_STATUSES: ReadonlySet<string> = new Set(['Applied', 'Rejected']);

/**
 * Business fields frozen while a proposal is `'Awaiting Approval'` (and after settlement) so a
 * proposer can never mutate the payload or target record after a review request has been raised
 * (Finding 421 / Frozen Test #8).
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

/**
 * Returns `true` only when the current async execution is inside the server-only
 * {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} frame scoped to this exact `proposalId`
 * (Findings 415 & 421). Direct client CRUD boundaries mask every outer frame.
 */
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
        const governanceErrors = this.evaluateProposalGovernanceErrors();
        if (governanceErrors.length > 0) {
            result.Errors.push(...governanceErrors);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const governanceErrors = this.evaluateProposalGovernanceErrors();
            if (governanceErrors.length > 0) {
                return this.refuseSave(governanceErrors[0].Message);
            }
        }
        return super.Save(options);
    }

    private evaluateProposalGovernanceErrors(): ValidationErrorInfo[] {
        const errors: ValidationErrorInfo[] = [];
        const inSettlement = IsInProposalSettlementScope(this.ID);

        if (IsSetByTransactionVariable(this, ['Status'])) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    'Status on MJ: AI Agent Learning Cycle Proposals cannot be bound via transaction variables.',
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }

        if (!this.IsSaved) {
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
            return errors;
        }

        const statusField = this.GetFieldByName('Status');
        const storedStatus = (statusField?.OldValue as ProposalStatus | null | undefined) ?? null;
        const nextStatus = this.Status;

        // Rule 1: Applied / Rejected are written ONLY by the server-only settlement operation.
        const enteringSettlementStatus =
            nextStatus != null && SETTLEMENT_ONLY_STATUSES.has(nextStatus) && storedStatus !== nextStatus;
        const alreadySettled = storedStatus != null && SETTLEMENT_ONLY_STATUSES.has(storedStatus);
        if ((enteringSettlementStatus || alreadySettled) && !inSettlement) {
            errors.push(
                new ValidationErrorInfo(
                    'Status',
                    `Proposal status "${nextStatus ?? storedStatus ?? ''}" may only be written through synchronous Canon proposal settlement.`,
                    this.Status,
                    ValidationErrorType.Failure,
                ),
            );
            return errors;
        }

        // Rule 2: While stored status is Awaiting Approval, payload and targets are frozen outside settlement.
        if (storedStatus === 'Awaiting Approval' && !inSettlement) {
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

            const approvalReqField = this.GetFieldByName('ApprovalRequestID');
            if (approvalReqField?.Dirty && approvalReqField.OldValue != null) {
                errors.push(
                    new ValidationErrorInfo(
                        'ApprovalRequestID',
                        'ApprovalRequestID cannot be reassigned once a review request has been linked to this proposal.',
                        this.ApprovalRequestID,
                        ValidationErrorType.Failure,
                    ),
                );
            }

            for (const fieldName of PROPOSAL_FROZEN_FIELDS_AWAITING_APPROVAL) {
                const field = this.GetFieldByName(fieldName);
                if (field?.Dirty) {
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
        }

        return errors;
    }

    private refuseSave(message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
