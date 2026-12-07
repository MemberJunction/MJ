/**
 * @fileoverview Server-side entity subclass for MJ: AI Agent Requests.
 *
 * After a human responds to an agent feedback request (from the Dashboard panel
 * or API), this subclass detects the status change and automatically triggers
 * agent resumption by spawning a new agent run with `lastRunId`.
 *
 * Guard: `ResumingAgentRunID` being null means "not yet processed". Once the
 * new run is created, the field is populated and the record is saved a second
 * time. The second save short-circuits because the guard is no longer null.
 *
 * Conversation-originated responses are handled by the chat resolver's
 * `syncFeedbackRequestFromConversation()` and never reach this code path.
 *
 * Ownership: a request is private to the user it is for. The UI role may create and update
 * requests (granted in `metadata/entity-permissions`), so `Validate()` keeps the rows per-user:
 * a non-Owner-type user may create a request only for themselves and may update only a request
 * that was already theirs (the PRE-save `RequestForUserID`). Owner-type users, the scheduler's
 * system user among them, are exempt, which is what cross-user paths such as Send Inter-Agent
 * Request run under. `AgentFeedbackCoordinator.CreateFeedbackRequest` saves a feedback request
 * as the system user only when its assignee came from metadata (agent type, category, request
 * type); an assignee the caller chose is held to this rule.
 *
 * Responder: `ResponseByUserID` is the server's record of who answered. A save that answers the request
 * (moves it into a responded status, a create included) sets it to the user the save runs as. On a workflow
 * step's request it does so only when the save is that user's own client request
 * (`ServerOperationScopeManager.IsInDirectClientCrud`), and sets nobody when server code answers, such as
 * an agent run calling Update Record as that user. No other save may change it.
 *
 * Workflow requests: a request naming a task-graph step (`OriginatingTaskID`) is how a person releases
 * that step, and the dispatcher settles the step from it. So only the dispatcher raises one (inside its
 * runtime-security scope), no request's `OriginatingTaskID` ever changes, a workflow request's question
 * (`Request`, `ResponseSchema`) is the dispatcher's, only a person's own request reassigns it, its answer
 * is written only by the save that gives it, and it cannot change once given. Server
 * code acting as the step's assignee could otherwise point an answer the person gave elsewhere at the
 * step, pre-create the request the dispatcher then adopts, or rewrite the question the person answers.
 *
 * Human-task providers: a request raised through the install's default provider (`HumanTaskProvider`) can be
 * answered there or here. The provider answers through `AnswerAgentRequestFromProvider`, which marks the save
 * via an internal package-private helper so the person who decided in the provider is recorded as the
 * responder. Any other answer withdraws the provider's copy, so nobody is left looking at an ask that has
 * already been answered.
 */

import { BaseEntity, BaseEntityResult, EntityDeleteOptions, EntitySaveOptions, LogError, LogStatus, LogWarning, Metadata, IMetadataProvider, RunInEntityTransaction, ServerOperationScopeManager, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
    IsCanonProposalSettlementRequestTypeID,
    IsCanonReviewerAgentID,
    IsNonWakingCanonRequestTypeID,
    MJAIAgentRequestEntity,
    MJAIAgentRunEntity,
    MJAIAgentRunStepEntity,
    MJConversationDetailEntity,
    PROPOSAL_LEDGER_ENTITY,
    ParseInstanceConstraintConflictSchema,
    RaiseDeduplicatedConstraintDisputeRequest,
    SettleProposalFromAgentRequest,
    StampServerCreatedCanonGovernanceSchema,
} from '@memberjunction/core-entities';
import { AgentResponseForm, ConversationUtility, MJAIAgentEntityExtended, ExecuteAgentParams, ResolveHumanTaskProvider, SameHumanTaskProvider, TASK_GRAPH_RUNTIME_SECURITY_OPERATION } from '@memberjunction/ai-core-plus';
import { ChatMessage } from '@memberjunction/ai';
import { AgentRunner } from './AgentRunner';
import { AgentWakeTriggerService } from './AgentWakeTriggerService';
import {
    AuthorizeCanonAuditResponse,
    AuthorizeConstraintDisputeResponse,
    ConsumeAgentRequestProviderAnswer,
    GetActiveCanonGovernanceCreateUserId,
    GetActiveDirectSettlementUserId,
    IsInAutoPromotionCloseRequestScope,
    IsInCanonWithdrawScope,
    IsInHumanTaskProviderClearScope,
    IsOwnerOrSystemUser,
    ParseOwnerConflictDecision,
    type ProviderAnswerMark,
    ResolveCanonGovernanceResponderUser,
    ResolveMetadataProvider,
    ResolveTransactionProvider,
} from './canon/CanonGovernanceRequestHelpers';

/** Statuses that indicate a human has responded */
const RESPONDED_STATUSES: readonly MJAIAgentRequestEntity['Status'][] = ['Approved', 'Rejected', 'Responded'];
/** Terminal statuses in which an Owner or system user may delete a Canon governance request (Findings 519 & 523 / A41). */
const TERMINAL_CANON_REQUEST_STATUSES: ReadonlySet<MJAIAgentRequestEntity['Status']> = new Set([
    ...RESPONDED_STATUSES,
    'Canceled',
    'Expired',
]);
/** A workflow request's question: written by the task-graph dispatcher that raises it, and by nothing else. */
const WORKFLOW_QUESTION_FIELDS = ['Request', 'ResponseSchema'];
/** A request's answer: fixed for a workflow request once it is given. */
const ANSWER_FIELDS = ['Status', 'Response', 'ResponseData'];
/** What an answer says: written to an open workflow request only by the save that answers it. */
const ANSWER_DATA_FIELDS = ['Response', 'ResponseData'];
/** Fields frozen after create on every Canon governance request (Findings 450 & 476). */
const CANON_GOVERNANCE_FROZEN_FIELDS = [
    'RequestTypeID',
    'AgentID',
    'Request',
    'ResponseSchema',
    'RequestForUserID',
    'HumanTaskProvider',
] as const;

/** Non-waking Canon governance request families (Slices 4.2 & 4.5, Findings 413, 450, 476). */
type CanonGovernanceFamily =
    | 'none'
    | 'proposal_settlement'
    | 'instance_constraint_conflict'
    | 'constraint_dispute'
    | 'audit';

/** Sentinel thrown inside `RunInEntityTransaction` when `super.Save()` already recorded its own failure. */
class InnerAgentRequestSaveFailedError extends Error {
    constructor() {
        super('Inner agent request save failed');
    }
}

@RegisterClass(BaseEntity, 'MJ: AI Agent Requests')
export class MJAIAgentRequestEntityServer extends MJAIAgentRequestEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateOwnership(result);
        this.validateResponderUnchanged(result);
        this.validateWorkflowRequest(result);
        this.validateCanonGovernanceRequest(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /** Whether this save answers the request: moves it into a responded status, a create included. */
    private answersRequest(): boolean {
        if (!RESPONDED_STATUSES.includes(this.Status)) {
            return false;
        }
        return !this.IsSaved || this.GetFieldByName('Status')?.OldValue !== this.Status;
    }

    /**
     * `ResponseByUserID` is the server's record of who answered ({@link Save} sets it when a save answers
     * the request), so no other save may change it, an Owner-type user's included.
     */
    private validateResponderUnchanged(result: ValidationResult): void {
        if (this.IsSaved && !this.answersRequest() && this.GetFieldByName('ResponseByUserID')?.Dirty) {
            result.Errors.push(new ValidationErrorInfo(
                'ResponseByUserID',
                'ResponseByUserID records who answered the request: the server sets it when the request is answered, and it cannot be changed.',
                this.ResponseByUserID,
                ValidationErrorType.Failure
            ));
        }
        const storedReq = this.GetFieldByName('Request')?.OldValue ?? this.Request;
        if (this.IsSaved && typeof storedReq === 'string' && storedReq.includes('[reply-binding:') && (this.GetFieldByName('Request')?.Dirty || this.GetFieldByName('Comments')?.Dirty)) {
            result.Errors.push(new ValidationErrorInfo('Comments', 'Reply-bound approval requests cannot alter Request or Comments after creation.', this.Comments, ValidationErrorType.Failure));
        }
    }

    /**
     * The workflow-request rules (see the file header): `OriginatingTaskID` never changes; outside the
     * dispatcher's scope, a workflow request cannot be created, its question cannot change, and once
     * answered its answer cannot change.
     */
    private validateWorkflowRequest(result: ValidationResult): void {
        const refuse = (field: string, message: string): void => {
            result.Errors.push(new ValidationErrorInfo(field, message, this.GetFieldByName(field)?.Value, ValidationErrorType.Failure));
        };
        if (this.IsSaved && this.GetFieldByName('OriginatingTaskID')?.Dirty) {
            refuse('OriginatingTaskID', 'OriginatingTaskID cannot change after a request is created: a workflow step settles from the requests that name it.');
            return;
        }
        if (this.OriginatingTaskID == null || this.inDispatcherScope()) {
            return;
        }
        if (!this.IsSaved) {
            refuse('OriginatingTaskID', 'Only the task-graph dispatcher raises a request for a workflow step.');
            return;
        }
        for (const field of WORKFLOW_QUESTION_FIELDS) {
            if (this.GetFieldByName(field)?.Dirty) {
                refuse(field, `${field} of a workflow step's request is the dispatcher's question and cannot be changed.`);
            }
        }
        // Who answers: a person may hand it to someone else (Reassign), but code acting as them cannot.
        if (this.GetFieldByName('RequestForUserID')?.Dirty && !ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
            refuse('RequestForUserID', "A workflow step's request is reassigned only by a person's own request.");
        }
        const storedStatus = this.GetFieldByName('Status')?.OldValue as MJAIAgentRequestEntity['Status'] | null | undefined;
        if (storedStatus && RESPONDED_STATUSES.includes(storedStatus)) {
            for (const field of ANSWER_FIELDS) {
                if (this.GetFieldByName(field)?.Dirty) {
                    refuse(field, `A workflow step's request cannot change ${field} once it has been answered.`);
                }
            }
        } else if (!this.answersRequest()) {
            // Open: the answer is written by the save that gives it. Filled in beforehand, it would ride on the
            // person's approval (an approve button leaves it as it is) into the step's output as reviewed data.
            for (const field of ANSWER_DATA_FIELDS) {
                if (this.GetFieldByName(field)?.Dirty) {
                    refuse(field, `A workflow step's request takes ${field} only from the save that answers it.`);
                }
            }
        }
    }

    /**
     * Reads the persisted (`OldValue`) value of a string field on an update, or the current value on
     * a create (Finding 450). When a field is dirty on an update, NEVER falls back to the mutated
     * value so callers cannot reclassify an ordinary request into (or out of) Canon governance.
     */
    private storedStringField(
        fieldName: 'RequestTypeID' | 'AgentID' | 'RequestForUserID' | 'Status' | 'ResponseSchema' | 'HumanTaskProvider',
    ): string | null {
        const current = this[fieldName] ?? null;
        if (!this.IsSaved) {
            return current;
        }
        const field = this.GetFieldByName(fieldName);
        if (field?.Dirty) {
            return typeof field.OldValue === 'string' ? field.OldValue : null;
        }
        if (field && field.OldValue !== undefined && field.OldValue !== null) {
            return typeof field.OldValue === 'string' ? field.OldValue : null;
        }
        return current;
    }

    /**
     * Classifies this request into its non-waking Canon governance family STRICTLY from STORED
     * `RequestTypeID` and `AgentID` on update (current values on create; Findings 413 & 450).
     */
    private canonGovernanceFamily(): CanonGovernanceFamily {
        const storedRequestTypeID = this.storedStringField('RequestTypeID');
        const storedAgentID = this.storedStringField('AgentID');
        if (storedRequestTypeID != null) {
            if (UUIDsEqual(storedRequestTypeID, CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID)) {
                return 'instance_constraint_conflict';
            }
            if (UUIDsEqual(storedRequestTypeID, CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID)) {
                return 'constraint_dispute';
            }
            if (UUIDsEqual(storedRequestTypeID, CANON_AUDIT_REQUEST_TYPE_ID)) {
                return 'audit';
            }
            if (IsCanonProposalSettlementRequestTypeID(storedRequestTypeID)) {
                return 'proposal_settlement';
            }
        }
        return IsCanonReviewerAgentID(storedAgentID) ? 'proposal_settlement' : 'none';
    }

    /**
     * True when this request belongs to a non-waking Canon governance workflow (Slices 4.2 & 4.5,
     * Findings 413 & 450): decided ONLY from STORED `RequestTypeID` and `AgentID` on update.
     */
    private isNonWakingCanonGovernanceRequest(): boolean {
        return this.canonGovernanceFamily() !== 'none';
    }

    /**
     * Enforces Finding 450 invariants on Canon governance requests:
     * 1. An ordinary saved request can NEVER be reclassified into a Canon governance request on update.
     * 2. A new Canon governance request must start in `'Requested'` status.
     * 3. On any saved Canon governance request, `RequestTypeID`, `AgentID`, `Request`, `ResponseSchema`,
     *    and `RequestForUserID` are frozen after create (blocks reclassification, text rewrite, and
     *    self-assignment).
     * 4. `Status` may only leave `'Requested'` via the settlement path (`Approved`/`Rejected`/`Responded`)
     *    or explicit server withdrawal (`Canceled` inside {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION});
     *    leaving any non-`'Requested'` status (e.g. `Canceled -> Approved`, `Approved -> Rejected`) or
     *    mutating answers after completion is always refused.
     */
    private validateCanonGovernanceRequest(result: ValidationResult): void {
        const refuse = (field: string, message: string): void => {
            result.Errors.push(new ValidationErrorInfo(field, message, this.GetFieldByName(field)?.Value, ValidationErrorType.Failure));
        };

        const isStoredCanon = this.isNonWakingCanonGovernanceRequest();
        if (this.IsSaved && !isStoredCanon) {
            const nextIsCanon =
                IsNonWakingCanonRequestTypeID(this.RequestTypeID) ||
                IsCanonReviewerAgentID(this.AgentID);
            if (nextIsCanon) {
                const field = IsNonWakingCanonRequestTypeID(this.RequestTypeID) ? 'RequestTypeID' : 'AgentID';
                refuse(field, 'An existing agent request cannot be reclassified into a Canon governance request.');
            }
            return;
        }

        if (!isStoredCanon) {
            return;
        }

        if (!this.IsSaved) {
            // Finding 541: Canon governance requests can ONLY be created inside a server operation scope.
            if (!GetActiveCanonGovernanceCreateUserId()) {
                refuse('RequestTypeID', 'Canon governance requests can only be created through server-authorized Canon governance workflows.');
            }
            if (this.Status != null && this.Status !== 'Requested') {
                refuse('Status', `New Canon governance requests must start in "Requested" status (got "${this.Status}").`);
            }
            return;
        }

        // Saved Canon governance request: freeze RequestTypeID, AgentID, Request, ResponseSchema, RequestForUserID, HumanTaskProvider.
        for (const fieldName of CANON_GOVERNANCE_FROZEN_FIELDS) {
            const field = this.GetFieldByName(fieldName);
            if (field?.Dirty) {
                const oldVal = field.OldValue ?? null;
                const nextVal = this[fieldName] ?? null;
                const sameUuid =
                    typeof oldVal === 'string' &&
                    typeof nextVal === 'string' &&
                    (fieldName === 'RequestTypeID' || fieldName === 'AgentID' || fieldName === 'RequestForUserID') &&
                    UUIDsEqual(oldVal, nextVal);
                // Finding 515: allow clearing HumanTaskProvider from stored value to null inside server recovery scope.
                const allowedProviderClear =
                    fieldName === 'HumanTaskProvider' && oldVal != null && nextVal === null && IsInHumanTaskProviderClearScope(this.ID, this.ContextCurrentUser);
                if (!sameUuid && !allowedProviderClear && oldVal !== nextVal) {
                    refuse(fieldName, `${fieldName} on a Canon governance request is frozen after creation.`);
                }
            }
        }

        const storedStatus = this.storedStringField('Status');
        const statusField = this.GetFieldByName('Status');
        const statusChanged = Boolean(statusField?.Dirty) && storedStatus !== this.Status;

        if (storedStatus !== 'Requested') {
            if (statusChanged) {
                refuse('Status', `Cannot change Canon governance request status from "${storedStatus ?? ''}" to "${this.Status}" once it is no longer Requested.`);
            }
            for (const field of ANSWER_DATA_FIELDS) {
                if (this.GetFieldByName(field)?.Dirty) {
                    refuse(field, `Cannot modify ${field} on a Canon governance request once it is no longer Requested.`);
                }
            }
            return;
        }

        if (statusChanged) {
            if (this.Status === 'Canceled') {
                if (!IsInCanonWithdrawScope(this.ID)) {
                    refuse('Status', 'Canon governance requests cannot be canceled directly; withdraw through the server proposal withdrawal scope.');
                }
            } else if (!RESPONDED_STATUSES.includes(this.Status)) {
                refuse('Status', `Invalid status transition "${storedStatus}" -> "${this.Status}" on a Canon governance request.`);
            }
        } else {
            for (const field of ANSWER_DATA_FIELDS) {
                if (this.GetFieldByName(field)?.Dirty) {
                    refuse(field, `Canon governance request takes ${field} only from the save that answers it.`);
                }
            }
        }
    }

    /** Whether this save runs inside the task-graph dispatcher's runtime-security scope, bound to its user. */
    private inDispatcherScope(): boolean {
        // No user, no scope: without one, IsOperationActive would match a frame bound to anybody.
        return this.ContextCurrentUser != null && ServerOperationScopeManager.Instance.IsOperationActive(
            [TASK_GRAPH_RUNTIME_SECURITY_OPERATION], 'MJ: AI Agent Requests', this.ContextCurrentUser,
        );
    }

    /**
     * A non-Owner-type user may only save a request that is for them: on create, the one they
     * are creating; on update, the one it was for before this save (so reassigning
     * RequestForUserID cannot bypass the gate).
     *
     * Finding 416 & 541: Canon governance review requests are addressed to no single user
     * (`RequestForUserID = null`). Only server-authorized governance workflows may create them
     * (enforced by `validateCanonGovernanceRequest`), while stewards may answer an already-saved
     * unassigned request while pre-save `RequestForUserID` is `null`; synchronous settlement
     * enforces explicit per-graph `Approve` permission and refuses proposer self-settlement.
     */
    private validateOwnership(result: ValidationResult): void {
        const user = this.ContextCurrentUser;
        if (!user || IsOwnerOrSystemUser(user)) {
            return;
        }
        const reqForField = this.GetFieldByName('RequestForUserID');
        const preSaveOwner = this.IsSaved
            ? (reqForField?.OldValue as string | null | undefined)
            : this.RequestForUserID;
        if (this.isNonWakingCanonGovernanceRequest() && preSaveOwner == null) {
            // Finding 450: on update, RequestForUserID is frozen (handled in validateCanonGovernanceRequest);
            // on create, non-Owner callers may create unassigned (null) or for themselves only.
            if (this.RequestForUserID != null && (this.IsSaved || !UUIDsEqual(this.RequestForUserID, user.ID))) {
                result.Errors.push(new ValidationErrorInfo(
                    'RequestForUserID',
                    'An agent request is private to the user it is for — you can only create or modify your own requests.',
                    this.RequestForUserID,
                    ValidationErrorType.Failure
                ));
            }
            return;
        }
        const effectiveOwner = preSaveOwner ?? this.RequestForUserID;
        if (effectiveOwner && !UUIDsEqual(effectiveOwner, user.ID)) {
            result.Errors.push(new ValidationErrorInfo(
                'RequestForUserID',
                'An agent request is private to the user it is for — you can only create or modify your own requests.',
                this.RequestForUserID,
                ValidationErrorType.Failure
            ));
        }
    }

    /**
     * Guards deleting ANY Canon governance request (classified strictly from stored `OldValue`;
     * Findings 476 & 519 / Ruling A41):
     * - Open (`Requested`) requests are NEVER deletable (must be resolved or withdrawn first).
     * - Terminal requests (`Approved`, `Canceled`, `Expired`, `Rejected`, `Responded`, read from
     *   stored `OldValue`) may be deleted ONLY by an Owner or system user.
     */
    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (this.isNonWakingCanonGovernanceRequest()) {
            const storedStatus = this.storedStringField('Status') as MJAIAgentRequestEntity['Status'] | null;
            if (!storedStatus || !TERMINAL_CANON_REQUEST_STATUSES.has(storedStatus)) {
                this.recordSettlementSaveFailure(
                    'Open Canon governance requests cannot be deleted; resolve or withdraw them to a terminal status first.',
                    'delete',
                );
                return false;
            }
            if (!IsOwnerOrSystemUser(this.ContextCurrentUser)) {
                this.recordSettlementSaveFailure(
                    'Only an Owner or system user may delete a terminal Canon governance request.',
                    'delete',
                );
                return false;
            }
        }
        return super.Delete(options);
    }

    /**
     * Saves this `MJ: AI Agent Requests` record, enforcing Canon governance creation/mutation guards
     * and synchronously settling linked Canon learning-cycle proposals inside the same entity
     * transaction (Slices 4.2 & 4.5, Findings 413, 415, 424, 476, 483, 494, 541, 555).
     */
    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const statusField = this.GetFieldByName('Status');
        const wasNewRecord = !this.IsSaved;
        const wasRequested = wasNewRecord ? statusField?.Value === 'Requested' : this.storedStringField('Status') === 'Requested';
        const isNowResponded = RESPONDED_STATUSES.includes(this.Status);
        const isDirectClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
        const canonFamily = this.canonGovernanceFamily();
        const isNonWakingCanon = canonFamily !== 'none';
        const isProposalSettlement = canonFamily === 'proposal_settlement';
        const providerAnswer = ConsumeAgentRequestProviderAnswer(this);
        const answeredByProvider = providerAnswer != null && SameHumanTaskProvider(providerAnswer.ProviderKey, this.storedStringField('HumanTaskProvider'));

        const canonPreCheck = new ValidationResult();
        this.validateCanonGovernanceRequest(canonPreCheck);
        if (canonPreCheck.Errors.length > 0) {
            this.recordSettlementSaveFailure(canonPreCheck.Errors[0].Message);
            return false;
        }

        // Finding 541 & 562: bind the active server-create userId (defense-in-depth recheck of
        // validateCanonGovernanceRequest) and stamp authoritative server-created raiser metadata.
        if (wasNewRecord && isNonWakingCanon) {
            const createUserId = GetActiveCanonGovernanceCreateUserId();
            if (!createUserId) {
                this.recordSettlementSaveFailure('Canon governance requests can only be created through server-authorized Canon governance workflows.');
                return false;
            }
            this.ResponseSchema = StampServerCreatedCanonGovernanceSchema(this.ResponseSchema, createUserId);
        }

        const md = ResolveMetadataProvider(this.ProviderToUse);
        const actingUserResult = await this.resolveCanonGovernanceActingUser(
            isNonWakingCanon && wasRequested && isNowResponded && answeredByProvider,
            providerAnswer,
            md,
        );
        if ('ErrorMessage' in actingUserResult) {
            this.recordSettlementSaveFailure(actingUserResult.ErrorMessage);
            return false;
        }

        const directSettlementUserId = isProposalSettlement ? GetActiveDirectSettlementUserId(this.ID) : null;
        const isAutoPromotionClose = isProposalSettlement && IsInAutoPromotionCloseRequestScope(this.ID, this.ContextCurrentUser);
        if (this.answersRequest()) {
            if (isAutoPromotionClose) {
                this.ResponseByUserID = null;
            } else {
                this.stampResponseByUserId(isDirectClientCrud, isNonWakingCanon, isProposalSettlement, answeredByProvider, providerAnswer, actingUserResult.User, directSettlementUserId);
            }
        }

        if (isProposalSettlement && wasRequested && isNowResponded && directSettlementUserId === null && !isAutoPromotionClose) {
            return this.saveProposalSettlementRequest(options, isDirectClientCrud, answeredByProvider, actingUserResult.User, md);
        }

        if (wasRequested && isNowResponded && (canonFamily === 'instance_constraint_conflict' || canonFamily === 'constraint_dispute' || canonFamily === 'audit')) {
            const handled = await this.authorizeOrHandleNonProposalCanonResponse(canonFamily, options, answeredByProvider, actingUserResult.User, md);
            if (handled !== null) return handled;
        }

        if (!(await super.Save(options))) return false;
        if (wasRequested && isNowResponded && this.HumanTaskProvider && !answeredByProvider) this.withdrawProviderTask();
        if (isNonWakingCanon) return true;

        this.dispatchPostSaveAgentWake(wasNewRecord, wasRequested, isNowResponded, md);
        return true;
    }

    /** Resolves the acting user for Canon governance responses (Finding 483: never falls back to SYSTEM_USER for provider answers). */
    private async resolveCanonGovernanceActingUser(
        requiresProviderResponder: boolean,
        providerAnswer: ProviderAnswerMark | null,
        md: IMetadataProvider | undefined,
    ): Promise<{ readonly Ok: true; readonly User: UserInfo | null } | { readonly Ok: false; readonly ErrorMessage: string }> {
        if (!requiresProviderResponder) return { Ok: true, User: this.ContextCurrentUser ?? null };
        const resolved = await ResolveCanonGovernanceResponderUser(providerAnswer?.RespondingUserID, md);
        return resolved
            ? { Ok: true, User: resolved }
            : { Ok: false, ErrorMessage: 'Answering a Canon governance request through a human-task provider requires a valid, resolvable RespondingUserID.' };
    }

    /** Stamps `ResponseByUserID` authoritatively when a save answers this request. */
    private stampResponseByUserId(
        isDirectClientCrud: boolean,
        isNonWakingCanon: boolean,
        isProposalSettlement: boolean,
        answeredByProvider: boolean,
        providerAnswer: ProviderAnswerMark | null,
        governanceActingUser: UserInfo | null,
        directSettlementUserId: string | null,
    ): void {
        if (directSettlementUserId !== null) {
            this.ResponseByUserID = directSettlementUserId;
        } else if (isNonWakingCanon && answeredByProvider && governanceActingUser) {
            this.ResponseByUserID = governanceActingUser.ID;
        } else if (providerAnswer?.RespondingUserID && this.OriginatingTaskID == null) {
            this.ResponseByUserID = providerAnswer.RespondingUserID;
        } else {
            const requiresHumanBoundary = this.OriginatingTaskID != null || isProposalSettlement;
            this.ResponseByUserID = isDirectClientCrud || !requiresHumanBoundary ? (this.ContextCurrentUser?.ID ?? null) : null;
        }
    }

    /** Synchronously settles a Canon proposal review request in the same entity transaction (Slice 4.2, Findings 415–535). */
    private async saveProposalSettlementRequest(
        options: EntitySaveOptions | undefined,
        isDirectClientCrud: boolean,
        answeredByProvider: boolean,
        actingUser: UserInfo | null,
        md: IMetadataProvider | undefined,
    ): Promise<boolean> {
        if (!actingUser) {
            this.recordSettlementSaveFailure('Answering a Canon proposal review request requires an authenticated ContextCurrentUser.');
            return false;
        }
        if (!isDirectClientCrud && !answeredByProvider) {
            this.recordSettlementSaveFailure('Canon proposal review requests can only be settled by a direct human client request or a verified human-task provider response.');
            return false;
        }
        const txProvider = ResolveTransactionProvider(md);
        if (!md || !txProvider) {
            this.recordSettlementSaveFailure(`Refusing to settle Canon proposal review request '${this.ID}' without an entity-transaction-capable provider.`);
            return false;
        }
        try {
            await RunInEntityTransaction(txProvider, async () => {
                if (!(await super.Save(options))) throw new InnerAgentRequestSaveFailedError();
                const saveScope = { operationKey: GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION, source: 'ServerEngine' as const, allowedEntities: [AGENT_REQUESTS_ENTITY], userId: actingUser.ID, targetRecordId: this.ID };
                const runSettlement = () => ServerOperationScopeManager.Instance.RunWithAuthority(saveScope, () => SettleProposalFromAgentRequest(this, actingUser, md));
                const providerScope = { operationKey: GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION, source: 'ServerEngine' as const, allowedEntities: [PROPOSAL_LEDGER_ENTITY], userId: actingUser.ID, targetRecordId: this.ID };
                const settlement = answeredByProvider
                    ? await ServerOperationScopeManager.Instance.RunWithAuthority(providerScope, runSettlement)
                    : await runSettlement();
                if (!settlement.Settled) {
                    throw new Error(settlement.ErrorMessage ?? `Canon proposal settlement did not complete for request '${this.ID}'.`);
                }
            });
        } catch (error: unknown) {
            if (error instanceof InnerAgentRequestSaveFailedError) return false;
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Canon proposal settlement rolled back for request ${this.ID}: ${message}`);
            this.recordSettlementSaveFailure(message);
            return false;
        }
        if (this.HumanTaskProvider && !answeredByProvider) this.withdrawProviderTask();
        return true;
    }

    /** Authorizes Families B/C/D responses; returns `boolean` if fully saved/failed or `null` to continue to `super.Save()`. */
    private async authorizeOrHandleNonProposalCanonResponse(
        canonFamily: 'instance_constraint_conflict' | 'constraint_dispute' | 'audit',
        options: EntitySaveOptions | undefined,
        answeredByProvider: boolean,
        actingUser: UserInfo | null,
        md: IMetadataProvider | undefined,
    ): Promise<boolean | null> {
        if (!md) {
            this.recordSettlementSaveFailure(`Cannot resolve Canon governance request '${this.ID}' without a metadata provider.`);
            return false;
        }
        if (canonFamily === 'instance_constraint_conflict') {
            return this.saveInstanceConstraintConflictResponse(options, answeredByProvider, actingUser, md);
        }
        const authError = canonFamily === 'constraint_dispute'
            ? await AuthorizeConstraintDisputeResponse(this.ID, this.storedStringField('ResponseSchema'), actingUser, md)
            : await AuthorizeCanonAuditResponse(this.ID, this.storedStringField('ResponseSchema'), actingUser, md);
        if (authError) {
            this.recordSettlementSaveFailure(authError);
            return false;
        }
        return null;
    }

    /** Triggers agent resumption or AgentWake after saving a non-Canon request. */
    private dispatchPostSaveAgentWake(
        wasNewRecord: boolean,
        wasRequested: boolean,
        isNowResponded: boolean,
        md: IMetadataProvider | undefined,
    ): void {
        // Conversation-originated inline responses submit their follow-up message directly in chat
        // (`RunAIAgentFromConversationDetail` -> `syncFeedbackRequestFromConversation`), so skipping
        // `resumeAgent()` here prevents spawning a duplicate concurrent run.
        const shouldResume =
            wasRequested &&
            isNowResponded &&
            this.ResponseSource !== 'Conversation' &&
            this.OriginatingAgentRunID != null &&
            this.ResumingAgentRunID == null &&
            this.OriginatingTaskID == null;
        if (shouldResume) {
            this.resumeAgent().catch(error => {
                LogError(`Failed to resume agent for request ${this.ID}: ${(error as Error).message}`, undefined, error);
            });
            return;
        }
        if (this.OriginatingAgentRunID != null || this.ResumingAgentRunID != null || this.OriginatingTaskID != null || this.AgentID == null) {
            return;
        }
        if (wasRequested && isNowResponded) {
            AgentWakeTriggerService.Instance.TriggerWakeOnAgentRequestResolution(this, this.ContextCurrentUser, md).catch(error => {
                LogError(`Failed to schedule resolution wake for request ${this.ID}: ${(error as Error).message}`, undefined, error);
            });
        } else if (wasNewRecord && this.Status === 'Requested') {
            AgentWakeTriggerService.Instance.TriggerWakeOnIncomingInterAgentRequest(this, this.ContextCurrentUser, md).catch(error => {
                LogError(`Failed to schedule incoming inter-agent wake for request ${this.ID}: ${(error as Error).message}`, undefined, error);
            });
        }
    }

    /** Handles Family B (`Canon Instance Constraint Conflict`, D62): owner-only response & optional dispute escalation. */
    private async saveInstanceConstraintConflictResponse(
        options: EntitySaveOptions | undefined,
        answeredByProvider: boolean,
        actingUser: UserInfo | null,
        md: IMetadataProvider,
    ): Promise<boolean> {
        if (!actingUser) {
            this.recordSettlementSaveFailure('Answering a Canon Instance Constraint Conflict request requires an authenticated ContextCurrentUser.');
            return false;
        }
        const storedForUser = this.storedStringField('RequestForUserID');
        const isTargetOwner = Boolean(storedForUser && UUIDsEqual(storedForUser, actingUser.ID));
        if (!IsOwnerOrSystemUser(actingUser) && !isTargetOwner) {
            this.recordSettlementSaveFailure('Only the personal agent instance owner (or an Owner/System user) may respond to a Canon Instance Constraint Conflict request.');
            return false;
        }
        const parsedData = this.ResponseData ? SafeJSONParse<Record<string, unknown>>(this.ResponseData) : null;
        if (ParseOwnerConflictDecision(parsedData?.['decision']) === 'dispute') {
            const schema = ParseInstanceConstraintConflictSchema(this.storedStringField('ResponseSchema'));
            if (!schema) {
                this.recordSettlementSaveFailure('Canon Instance Constraint Conflict request is missing valid conflict metadata in ResponseSchema.');
                return false;
            }
            const reasonFromData = typeof parsedData?.['reason'] === 'string' ? parsedData['reason'].trim() : '';
            const disputeReason = reasonFromData || this.Response?.trim() || this.Comments?.trim() || '';
            const txProvider = ResolveTransactionProvider(md);
            if (!txProvider) {
                this.recordSettlementSaveFailure(`Refusing to escalate Canon Instance Constraint Conflict request '${this.ID}' without an entity-transaction-capable provider.`);
                return false;
            }
            try {
                await RunInEntityTransaction(txProvider, async () => {
                    if (!(await super.Save(options))) throw new InnerAgentRequestSaveFailedError();
                    await RaiseDeduplicatedConstraintDisputeRequest(
                        {
                            conflictRequestId: this.ID, instanceAgentId: schema.instanceAgentId,
                            instanceAgentName: schema.instanceAgentName, ownerUserId: schema.ownerUserId,
                            constraintKind: schema.constraintKind, constraintId: schema.constraintId,
                            constraintTitle: schema.constraintTitle, graphId: schema.graphId, disputeReason,
                        },
                        actingUser,
                        md,
                    );
                });
            } catch (error: unknown) {
                if (error instanceof InnerAgentRequestSaveFailedError) return false;
                const message = error instanceof Error ? error.message : String(error);
                LogError(`Canon constraint dispute escalation rolled back for request ${this.ID}: ${message}`);
                this.recordSettlementSaveFailure(message);
                return false;
            }
        } else if (!(await super.Save(options))) {
            return false;
        }
        if (this.HumanTaskProvider && !answeredByProvider) this.withdrawProviderTask();
        return true;
    }

    /**
     * Records a save- or delete-time failure on `this.LatestResult` so `Save()`/`Delete()` returns `false` cleanly.
     */
    private recordSettlementSaveFailure(message: string, resultType?: 'create' | 'update' | 'delete'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = resultType ?? (this.IsSaved ? 'update' : 'create');
        result.Message = message;
        result.StartedAt = result.EndedAt = new Date();
        if (typeof this.RegisterResultHistoryEntry === 'function') this.RegisterResultHistoryEntry(result);
        else if (Array.isArray(this.ResultHistory)) this.ResultHistory.push(result);
    }

    /**
     * The request was answered here (the inbox, the conversation, an API save), so the copy its human-task
     * provider raised is no longer needed. Best-effort and not awaited: the answer is already saved.
     */
    private withdrawProviderTask(): void {
        const key = this.HumanTaskProvider;
        const contextUser = this.ContextCurrentUser;
        const humanProvider = key ? ResolveHumanTaskProvider(key) : null;
        const md = ResolveMetadataProvider(this.ProviderToUse) ?? Metadata.Provider;
        if (!humanProvider || !contextUser) {
            LogError(`Agent request ${this.ID} was answered, but its human-task provider "${key}" could not be told to withdraw its copy (${humanProvider ? 'no context user' : 'not registered'})`);
            return;
        }
        humanProvider.WithdrawTask({
            Subject: { Kind: 'AgentRequest', AgentRequestID: this.ID, AgentRunID: this.OriginatingAgentRunID ?? null },
            Reason: 'completed-elsewhere',
            ExternalReference: this.HumanTaskExternalReference,
            ContextUser: contextUser,
            Provider: md,
        }).catch(error => {
            LogError(`Human-task provider "${key}" failed to withdraw its copy of agent request ${this.ID}: ${(error as Error).message}`, undefined, error);
        });
    }

    /**
     * Compose a user message from Response + ResponseData and spawn a new agent
     * run via AgentRunner. Then update this request with the new run's ID.
     */
    private async resumeAgent(): Promise<void> {
        const contextUser = this.ContextCurrentUser;
        if (!contextUser) {
            LogError(`Cannot resume agent for request ${this.ID}: no context user`);
            return;
        }

        // Load the originating agent run to get AgentID and ConversationID
        const md = ResolveMetadataProvider(this.ProviderToUse);
        if (!md) {
            LogError(`Cannot resume agent for request ${this.ID}: provider is not a metadata provider`);
            return;
        }
        const originatingRun = await md.GetEntityObject<MJAIAgentRunEntity>(
            'MJ: AI Agent Runs',
            contextUser
        );
        if (!(await originatingRun.Load(this.OriginatingAgentRunID!))) {
            LogError(`Cannot resume agent for request ${this.ID}: originating run ${this.OriginatingAgentRunID} not found`);
            return;
        }

        // Load the agent entity
        const agentEntity = await md.GetEntityObject<MJAIAgentEntityExtended>(
            'MJ: AI Agents',
            contextUser
        );
        if (!(await agentEntity.Load(originatingRun.AgentID))) {
            LogError(`Cannot resume agent for request ${this.ID}: agent ${originatingRun.AgentID} not found`);
            return;
        }

        // Compose the user message from Response + ResponseData
        const userMessage = this.composeUserMessage();

        const conversationMessages: ChatMessage[] = [];
        if (userMessage) {
            conversationMessages.push({
                role: 'user',
                content: userMessage
            });
        }

        // Plan Mode resumes must re-enable plan mode so the framework's gate re-engages and can
        // distinguish an approved plan (proceed) from a rejected one (present a revised plan). Only
        // do this when the request originated from a 'Plan' run-step — regular Chat-clarification
        // resumes stay exactly as they were (planMode left undefined). resolvePlanModeGate then reads
        // this run's request status to decide approved-vs-rejected; see base-agent.ts.
        const isPlanResume = await this.isPlanStepResume(md, contextUser);

        // The resumed run writes and reads on the fork of the message that spawned the originating run.
        const branchId = await this.resolveOriginatingBranchId(md, contextUser, originatingRun);

        // Run the agent with lastRunId to continue the conversation
        const runner = new AgentRunner();
        const allowHandoff = !(contextUser?.IsMagicLinkAnonymous || Boolean(contextUser?.WidgetGuestContext));
        const initialMessages = [...conversationMessages];
        const params: ExecuteAgentParams = {
            agent: agentEntity,
            conversationMessages: [...initialMessages],
            contextUser,
            lastRunId: this.OriginatingAgentRunID!,
            autoPopulateLastRunPayload: true,
            ...(allowHandoff ? { handoffChain: [] } : {}),
            ...(isPlanResume ? { planMode: true } : {}),
            ...(branchId ? { ConversationBranchID: branchId } : {})
        };

        LogStatus(`🔄 Resuming agent "${agentEntity.Name}" for feedback request ${this.ID}`);

        const result = await runner.RunAgentInConversation(params, {
            conversationId: originatingRun.ConversationID || undefined,
            userMessage: userMessage || undefined
        });

        // Link the new run to this request
        if (result.agentResult.agentRun?.ID) {
            this.ResumingAgentRunID = result.agentResult.agentRun.ID;
            const linkSaved = await super.Save();
            if (linkSaved) {
                LogStatus(`📋 Linked feedback request ${this.ID} → resuming run ${this.ResumingAgentRunID}`);
            } else {
                LogError(`Failed to save ResumingAgentRunID for request ${this.ID}`);
            }
        }

        if (allowHandoff && result.agentResult.handoff && result.conversationId && result.agentResponseDetailId) {
            await runner.FollowHandoffs({
                params: { ...params, conversationMessages: initialMessages },
                sourceResult: result.agentResult,
                conversationId: result.conversationId,
                sourceConversationDetailId: result.agentResponseDetailId,
                createArtifacts: true
            });
        }
    }

    /**
     * Returns the conversation branch of the message that spawned the originating run, or null
     * (Main) when the run has no conversation or message. A message that cannot be read is logged
     * and also gives null.
     */
    private async resolveOriginatingBranchId(
        md: IMetadataProvider,
        contextUser: BaseEntity['ContextCurrentUser'],
        originatingRun: MJAIAgentRunEntity
    ): Promise<string | null> {
        const detailId = originatingRun.ConversationDetailID;
        if (!originatingRun.ConversationID || !detailId) return null;
        try {
            const detail = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', contextUser);
            if (!(await detail.Load(detailId))) {
                LogError(`Resume for request ${this.ID}: conversation detail ${detailId} of run ${originatingRun.ID} not found; resuming on Main`);
                return null;
            }
            return detail.BranchID ?? null;
        } catch (error) {
            LogError(`Resume for request ${this.ID}: failed to load conversation detail ${detailId} of run ${originatingRun.ID}; resuming on Main: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Returns true when this request originated from a Plan Mode 'Plan' run-step, meaning the
     * resumed run should re-enable plan mode (so approved-vs-rejected is honored). Fails safe to
     * false (regular resume, plan mode off) if the originating step can't be loaded — the worst case
     * is that an approved plan proceeds, which is the desired outcome anyway.
     */
    private async isPlanStepResume(md: IMetadataProvider, contextUser: BaseEntity['ContextCurrentUser']): Promise<boolean> {
        if (!this.OriginatingAgentRunStepID) return false;
        try {
            const step = await md.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', contextUser);
            if (!(await step.Load(this.OriginatingAgentRunStepID))) return false;
            return step.StepType === 'Plan';
        } catch (error) {
            LogError(`isPlanStepResume: failed to load originating step ${this.OriginatingAgentRunStepID}: ${(error as Error).message}`);
            return false;
        }
    }

    /**
     * Build a conversation message from the structured ResponseData and
     * free-text Response fields. Uses the @{_mode:"form",...} token format
     * so the conversation UI renders the response as a styled card/pill.
     *
     * The token is also understood by ConversationUtility.FormToAgentContext()
     * which converts it to structured JSON for the agent's consumption.
     */
    private composeUserMessage(): string {
        const parts: string[] = [];
        const isApprovalRequest = this.Status === 'Approved' && Boolean(this.ID);

        // Include structured form data as @{...} token if present
        let includedStructuredForm = false;
        if (this.ResponseData) {
            try {
                const data = JSON.parse(this.ResponseData) as Record<string, unknown>;
                const entries = Object.entries(data);
                if (entries.length > 0) {
                    const schema = this.parseResponseSchema();
                    const fields = this.buildFormResponseFields(data);
                    const title = this.resolveFormTitle();
                    const approvalMeta = isApprovalRequest
                        ? {
                              decision: 'approve' as const,
                              ConfirmedApprovalRequestID: this.ID,
                              ...(schema?.approval?.actionLabel ? { actionLabel: schema.approval.actionLabel } : {}),
                              ...(schema?.approval?.targetSummary ? { targetSummary: schema.approval.targetSummary } : {}),
                          }
                        : this.Status === 'Rejected'
                          ? {
                                decision: 'reject' as const,
                                ...(schema?.approval?.actionLabel ? { actionLabel: schema.approval.actionLabel } : {}),
                                ...(schema?.approval?.targetSummary ? { targetSummary: schema.approval.targetSummary } : {}),
                            }
                          : undefined;
                    parts.push(ConversationUtility.CreateFormResponse('formSubmit', fields, title, approvalMeta));
                    includedStructuredForm = true;
                }
            } catch {
                // If ResponseData isn't valid JSON, include it raw
                parts.push(this.ResponseData);
            }
        }

        // Include free-text response
        if (this.Response) {
            parts.push(this.Response);
        }

        // Prefix with the action taken for clarity; include ConfirmedApprovalRequestID for
        // Approved Dashboard/API resumes even when no ResponseData fields were submitted.
        const statusPrefix = this.Status === 'Approved'
            ? (this.ID && !includedStructuredForm
                ? `Approved (ConfirmedApprovalRequestID: ${this.ID}).`
                : 'Approved.')
            : this.Status === 'Rejected'
                ? 'Rejected.'
                : '';

        if (statusPrefix && parts.length > 0) {
            return `${statusPrefix}\n\n${parts.join('\n\n')}`;
        } else if (statusPrefix) {
            return statusPrefix;
        }

        return parts.join('\n\n');
    }

    /**
     * Build the fields array for CreateFormResponse, resolving labels from
     * the ResponseSchema when available.
     */
    private buildFormResponseFields(
        data: Record<string, unknown>
    ): Array<{ name: string; value: unknown; label?: string; type?: string; displayValue?: string }> {
        const schema = this.parseResponseSchema();

        return Object.entries(data)
            .filter(([, value]) => value != null && value !== '')
            .map(([key, value]) => {
                const question = schema?.questions.find(q => q.id === key);
                const questionType = question
                    ? (typeof question.type === 'string' ? question.type : question.type.type)
                    : undefined;

                // Resolve display value for choice types
                let displayValue: string | undefined;
                if (question && questionType && ['buttongroup', 'radio', 'dropdown', 'checkbox'].includes(questionType)) {
                    displayValue = this.resolveChoiceLabel(question, value);
                }

                return {
                    name: key,
                    value,
                    label: question?.label || key,
                    type: questionType,
                    displayValue
                };
            });
    }

    /** Parse the ResponseSchema JSON into an AgentResponseForm, or null if unavailable */
    private parseResponseSchema(): AgentResponseForm | null {
        let rawSchema: string | null | undefined;
        try {
            rawSchema = this.ResponseSchema;
        } catch {
            // Unhydrated entity instances created via Object.create() lack BaseEntity field storage
            return null;
        }
        if (!rawSchema) return null;
        try {
            return JSON.parse(rawSchema) as AgentResponseForm;
        } catch (err: unknown) {
            LogWarning(`MJAIAgentRequestEntityServer: invalid ResponseSchema JSON on request ${this.ID}: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }

    /** Resolve the form title from the schema */
    private resolveFormTitle(): string | undefined {
        return this.parseResponseSchema()?.title;
    }

    /** Look up the display label for a choice value from the question's options */
    private resolveChoiceLabel(
        question: AgentResponseForm['questions'][number],
        value: unknown
    ): string | undefined {
        if (typeof question.type !== 'object' || !('options' in question.type)) return undefined;
        const options = question.type.options;
        const match = options.find(o => String(o.value) === String(value));
        return match?.label;
    }
}
