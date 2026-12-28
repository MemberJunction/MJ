/**
 * @fileoverview Server-only field guards, D61 route enforcement, and automatic D29
 * scoring/rescoring helpers for `MJAIAgentLearningCycleProposalEntityServer`
 * (Findings 589, 622, 623, 624, 632, 634, 636, 638, 639, 654).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    IMetadataProvider,
    LogError,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    WellKnownUserSource,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    EvaluateD61ProposalPolicy,
    ExtractPreservedAssertedScoringSignals,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
    GRAPH_PROPOSAL_REVIEW_RESET_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET,
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    ResolveCanonProposalScoringInput,
    StampProposalImpactAndConfidence,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
    type D61ProposalPolicyEvaluation,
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

/** Ledger metadata columns derived authoritatively from stored sources by server code (Findings 589, 634, 636; Astra R14-H8). */
export const PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS = [
    'ProposingModelID',
    'GeneratorMetadata',
    'SourceTrustCeiling',
    'DistinctUserCount',
] as const;

/** Verification & counterfactual replay columns writable ONLY inside `GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION` (Finding 638). */
export const PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS = [
    'CrossModelAgreementCount',
    'IsSingleModelOutlier',
    'GateProbability',
    'FalsifierVerdict',
    'FalsifierCritique',
    'VerificationMethod',
    'ReplayTrialsCount',
    'ReplayWinsCount',
    'ReplayLossesCount',
    'ReplayWinDelta',
    'QueryCheckPassed',
    'VerificationEvidence',
] as const;

export type ProposalVerificationServerOnlyFieldName = (typeof PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS)[number];

/**
 * Schema-accurate default/reset values for every column in {@link PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS}
 * (Opus R16-H1). Six columns are `NOT NULL DEFAULT` in both SQL Server and PostgreSQL; resetting
 * them to `null` breaks PostgreSQL `NOT NULL` constraints and lets SQL Server's `ISNULL(@X, [X])`
 * preserve stale verification results.
 */
export const PROPOSAL_VERIFICATION_DEFAULT_VALUES: Readonly<
    Record<ProposalVerificationServerOnlyFieldName, number | boolean | string | null>
> = {
    CrossModelAgreementCount: 1,
    IsSingleModelOutlier: false,
    GateProbability: null,
    FalsifierVerdict: null,
    FalsifierCritique: null,
    VerificationMethod: 'None',
    ReplayTrialsCount: 0,
    ReplayWinsCount: 0,
    ReplayLossesCount: 0,
    ReplayWinDelta: null,
    QueryCheckPassed: null,
    VerificationEvidence: null,
};

/**
 * Returns `true` when `value` matches the schema default for `fieldName` (Opus R16-H1).
 * When `allowNullForNotNullDefault` is `true` (used on create before DB defaults materialize),
 * `null`/`undefined` on a `NOT NULL DEFAULT` column is also accepted.
 */
export function IsProposalVerificationFieldAtDefault(
    fieldName: ProposalVerificationServerOnlyFieldName,
    value: unknown,
    allowNullForNotNullDefault = false,
): boolean {
    const defaultValue = PROPOSAL_VERIFICATION_DEFAULT_VALUES[fieldName];
    if (defaultValue === null) {
        return value == null;
    }
    if (value == null) {
        return allowNullForNotNullDefault;
    }
    if (typeof defaultValue === 'number') {
        return typeof value === 'number'
            ? value === defaultValue
            : typeof value === 'string' && value.trim().length > 0 && Number(value) === defaultValue;
    }
    if (typeof defaultValue === 'boolean') {
        if (typeof value === 'boolean') return value === defaultValue;
        if (typeof value === 'number') return (value !== 0) === defaultValue;
        if (typeof value === 'string') {
            const norm = value.trim().toLowerCase();
            if (norm === 'false' || norm === '0') return defaultValue === false;
            if (norm === 'true' || norm === '1') return defaultValue === true;
        }
        return false;
    }
    return typeof value === 'string' && value === defaultValue;
}

/** AI Reviewer columns writable ONLY inside `GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION` (or settlement reveal / review reset, Findings 589, 752, 755 & 756). */
export const PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS = [
    'AIReviewerDecision',
    'AIReviewerModelID',
    'AIReviewerRationale',
    'AIReviewerConfidence',
    'AIReviewedAt',
    'ReviewBrief',
    'AIReviewAttemptCount',
    'AIReviewState',
    'AIReviewLastError',
] as const;

const PROPOSAL_AI_REVIEW_SETTLEMENT_REVEAL_FIELDS = [
    'AIReviewerDecision',
    'AIReviewerRationale',
    'AIReviewerConfidence',
    'ReviewBrief',
] as const;

const PROPOSAL_AI_REVIEW_RESET_FIELDS = [
    'AIReviewAttemptCount',
    'AIReviewState',
    'AIReviewLastError',
] as const;

/** Settlement/promotion columns writable ONLY inside settlement / score / overrule scopes (Finding 589). */
export const PROPOSAL_SETTLEMENT_SERVER_ONLY_FIELDS = [
    'ReviewByDate',
    'PromotionRoute',
    'HumanOverruleReason',
] as const;

/** Complete list of all server-computed proposal columns guarded against direct client writes (Findings 589 & 638). */
export const ALL_PROPOSAL_SERVER_ONLY_FIELDS = [
    ...PROPOSAL_SCORE_SERVER_ONLY_FIELDS,
    ...PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS,
    ...PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS,
    ...PROPOSAL_AI_REVIEWER_SERVER_ONLY_FIELDS,
    ...PROPOSAL_SETTLEMENT_SERVER_ONLY_FIELDS,
] as const;

/** Fields whose change on a `Draft` proposal triggers automatic server-side D29 rescoring + D61 re-routing (Findings 623 & 636). */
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
const AI_REVIEW_RESET_FIELD_SET: ReadonlySet<string> = new Set(PROPOSAL_AI_REVIEW_RESET_FIELDS);
const OVERRULE_FIELD_SET: ReadonlySet<string> = new Set(['HumanOverruleReason']);
const VERIFICATION_FIELD_SET: ReadonlySet<string> = new Set(PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS);

export interface ServerScoredProposalSnapshot {
    readonly ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly ImpactInputs: string | null;
    readonly ConfidenceScore: number | null;
    readonly ConfidenceInputs: string | null;
    readonly SourceTrustCeiling: MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];
    readonly DistinctUserCount: number | null;
    readonly PromotionRoute: MJAIAgentLearningCycleProposalEntity['PromotionRoute'];
}

/**
 * True only inside {@link GRAPH_PROPOSAL_SCORE_STAMP_OPERATION} (`source === 'ServerEngine'`,
 * bound to `user` when provided, and bound to exact `targetRecordId === proposalId` on updates;
 * Findings 589 & 632).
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

/**
 * True only inside {@link GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION} (`source === 'ServerEngine'`,
 * exact `targetRecordId === proposalId`, Finding 638).
 */
export function IsInProposalVerificationStampScope(
    proposalId: string | null | undefined,
    user?: UserInfo | null,
): boolean {
    if (!proposalId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine' && frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

/**
 * Single canonical check for {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION} (`source === 'ServerEngine'`,
 * exact `targetRecordId === proposalId`, Findings 451 & 654).
 */
export function IsInProposalWithdrawScope(
    proposalId: string | null | undefined,
    user?: UserInfo | null,
): boolean {
    if (!proposalId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine' && frame.targetRecordId && UUIDsEqual(frame.targetRecordId, proposalId));
}

/** True only inside {@link GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION} (`source === 'ServerEngine'`, Finding 761). */
export function IsInProposalProvisionalExpiryCreateScope(user?: UserInfo | null): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine');
}

/** True only inside {@link GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION} (`source === 'ServerEngine'`, Wave 8 ADV-13). */
export function IsInProposalTaxonomyImportCreateScope(user?: UserInfo | null): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION],
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        user ?? undefined,
    );
    return Boolean(frame && frame.source === 'ServerEngine');
}

/** True only inside {@link GRAPH_PROPOSAL_REVIEW_RESET_OPERATION} (`source === 'ServerEngine'`, exact `targetRecordId`, Finding 756). */
export function IsInProposalReviewResetScope(
    proposalId: string | null | undefined,
    user?: UserInfo | null,
): boolean {
    if (!proposalId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_REVIEW_RESET_OPERATION],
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
        (entity.ConfidenceInputs ?? null) === (snapshot.ConfidenceInputs ?? null) &&
        (entity.SourceTrustCeiling ?? null) === (snapshot.SourceTrustCeiling ?? null) &&
        (entity.DistinctUserCount ?? null) === (snapshot.DistinctUserCount ?? null) &&
        (entity.PromotionRoute ?? null) === (snapshot.PromotionRoute ?? null)
    );
}

/** Refuses transaction-variable bindings on any server-only proposal field (Findings 589 & 638). */
export function CheckServerOnlyProposalTxVars(entity: MJAIAgentLearningCycleProposalEntity): ValidationErrorInfo | null {
    if (IsSetByTransactionVariable(entity, [...ALL_PROPOSAL_SERVER_ONLY_FIELDS, 'SamplerStrategy'])) {
        return new ValidationErrorInfo(
            'ImpactLevel',
            'Server-computed scoring, verification, AI reviewer, trust, SamplerStrategy, and routing fields on MJ: AI Agent Learning Cycle Proposals cannot be bound via transaction variables.',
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
 * Validates create-time server-only columns on `MJ: AI Agent Learning Cycle Proposals` (Findings 589 & 638).
 */
export function ValidateCreateServerOnlyProposalFields(
    entity: MJAIAgentLearningCycleProposalEntity,
    lastScoredSnapshot: ServerScoredProposalSnapshot | null,
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];
    const inScoreScope = IsInProposalScoreStampScope(null, entity.ContextCurrentUser);
    const alreadyServerScored = matchesLastServerScoredSnapshot(entity, lastScoredSnapshot);

    // Finding 761: 'Ratify Provisional Item' and 'Provisional Expiry' are strictly server-only and must be paired together.
    const isRatifyType = entity.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
    const isExpiryStrategy = entity.SamplerStrategy === PROVISIONAL_EXPIRY_SAMPLER_STRATEGY;
    if (isRatifyType || isExpiryStrategy) {
        if (!IsInProposalProvisionalExpiryCreateScope(entity.ContextCurrentUser)) {
            errors.push(
                new ValidationErrorInfo(
                    isRatifyType ? 'ProposalType' : 'SamplerStrategy',
                    `ProposalType '${RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE}' and SamplerStrategy '${PROVISIONAL_EXPIRY_SAMPLER_STRATEGY}' are server-only and cannot be created directly by clients (Finding 761).`,
                    isRatifyType ? entity.ProposalType : entity.SamplerStrategy,
                    ValidationErrorType.Failure,
                ),
            );
        } else if (isRatifyType !== isExpiryStrategy) {
            errors.push(
                new ValidationErrorInfo(
                    'SamplerStrategy',
                    `ProposalType '${RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE}' must be paired with SamplerStrategy '${PROVISIONAL_EXPIRY_SAMPLER_STRATEGY}' (Findings 761 & 763).`,
                    entity.SamplerStrategy,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    // Wave 8 ADV-13: 'Taxonomy Import' is server-only so clients cannot bypass D61 corroboration via direct CRUD.
    if (entity.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY && !IsInProposalTaxonomyImportCreateScope(entity.ContextCurrentUser)) {
        errors.push(
            new ValidationErrorInfo(
                'SamplerStrategy',
                `SamplerStrategy '${TAXONOMY_IMPORT_SAMPLER_STRATEGY}' is server-only and can only be created through RunCanonTaxonomyImport (Wave 8 ADV-13).`,
                entity.SamplerStrategy,
                ValidationErrorType.Failure,
            ),
        );
    }

    for (const fieldName of [
        'AIReviewerDecision',
        'AIReviewerModelID',
        'AIReviewerRationale',
        'AIReviewerConfidence',
        'AIReviewedAt',
        'ReviewBrief',
        'AIReviewState',
        'AIReviewLastError',
        'ReviewByDate',
        'HumanOverruleReason',
    ] as const) {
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
    const attemptField = entity.GetFieldByName('AIReviewAttemptCount');
    if (attemptField && attemptField.Value != null && Number(attemptField.Value) !== 0) {
        errors.push(
            new ValidationErrorInfo(
                'AIReviewAttemptCount',
                'Field "AIReviewAttemptCount" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be set on create.',
                attemptField.Value,
                ValidationErrorType.Failure,
            ),
        );
    }

    // Verification columns (Finding 638 + Opus R3-H4 + Opus R16-H1): reject ANY non-default value
    // on create regardless of `field.Dirty` (SetMany on a new record does not mark fields dirty).
    for (const fieldName of PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS) {
        const field = entity.GetFieldByName(fieldName);
        if (!field || IsProposalVerificationFieldAtDefault(fieldName, field.Value, true)) {
            continue;
        }
        errors.push(
            new ValidationErrorInfo(
                fieldName,
                `Field "${fieldName}" on MJ: AI Agent Learning Cycle Proposals is server-computed and cannot be written directly by clients.`,
                field.Value,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (!inScoreScope && !alreadyServerScored) {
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
        // Opus R4-M7: reject client-supplied ledger meta & PromotionRoute on create regardless of
        // `field.Dirty` (`SetMany` on a new record leaves `Dirty === false`). Only allow untouched
        // schema default `SourceTrustCeiling = 'Untrusted External'`.
        for (const fieldName of [...PROPOSAL_LEDGER_META_SERVER_ONLY_FIELDS, 'PromotionRoute'] as const) {
            const field = entity.GetFieldByName(fieldName);
            if (!field || field.Value == null) {
                continue;
            }
            const isUntouchedSchemaDefault =
                fieldName === 'SourceTrustCeiling' &&
                String(field.Value) === 'Untrusted External' &&
                !field.Dirty;
            if (!isUntouchedSchemaDefault) {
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
 * (Findings 589 & 638).
 */
export function ValidateUpdateServerOnlyProposalFields(
    entity: MJAIAgentLearningCycleProposalEntity,
    inSettlement: boolean,
    lastScoredSnapshot: ServerScoredProposalSnapshot | null,
    serverClearedVerification = false,
): {
    readonly Errors: ValidationErrorInfo[];
    readonly IsPureAuthorizedAIReviewUpdate: boolean;
    readonly IsPureAuthorizedReviewResetUpdate: boolean;
    readonly IsPureAuthorizedOverruleUpdate: boolean;
    readonly IsPureAuthorizedVerificationUpdate: boolean;
} {
    const errors: ValidationErrorInfo[] = [];
    const inScoreScope = IsInProposalScoreStampScope(entity.ID, entity.ContextCurrentUser);
    const inAIReviewScope = IsInProposalAIReviewStampScope(entity.ID, entity.ContextCurrentUser);
    const inReviewResetScope = IsInProposalReviewResetScope(entity.ID, entity.ContextCurrentUser);
    const inOverruleScope = IsInProposalOverruleStampScope(entity.ID, entity.ContextCurrentUser);
    const inVerificationScope = IsInProposalVerificationStampScope(entity.ID, entity.ContextCurrentUser);
    const inWithdrawScope = IsInProposalWithdrawScope(entity.ID, entity.ContextCurrentUser);
    const matchesServerScore = matchesLastServerScoredSnapshot(entity, lastScoredSnapshot);

    // Finding 761: never allow mutating ProposalType or SamplerStrategy to server-only ratification values on update.
    const propTypeField = entity.GetFieldByName('ProposalType');
    if (propTypeField?.Dirty && entity.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE) {
        errors.push(
            new ValidationErrorInfo(
                'ProposalType',
                `ProposalType cannot be changed to '${RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE}' on update (Finding 761).`,
                entity.ProposalType,
                ValidationErrorType.Failure,
            ),
        );
    }
    const strategyField = entity.GetFieldByName('SamplerStrategy');
    if (strategyField?.Dirty && entity.SamplerStrategy === PROVISIONAL_EXPIRY_SAMPLER_STRATEGY) {
        errors.push(
            new ValidationErrorInfo(
                'SamplerStrategy',
                `SamplerStrategy cannot be changed to '${PROVISIONAL_EXPIRY_SAMPLER_STRATEGY}' on update (Finding 761).`,
                entity.SamplerStrategy,
                ValidationErrorType.Failure,
            ),
        );
    }
    if (
        strategyField?.Dirty &&
        (entity.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY ||
            strategyField.OldValue === TAXONOMY_IMPORT_SAMPLER_STRATEGY)
    ) {
        errors.push(
            new ValidationErrorInfo(
                'SamplerStrategy',
                `SamplerStrategy cannot be changed to or from '${TAXONOMY_IMPORT_SAMPLER_STRATEGY}' on update (Wave 8 ADV-13).`,
                entity.SamplerStrategy,
                ValidationErrorType.Failure,
            ),
        );
    }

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
    checkGroup(['SourceTrustCeiling', 'DistinctUserCount'], inScoreScope || matchesServerScore);
    checkGroup(['ProposingModelID', 'GeneratorMetadata'], inScoreScope);
    const matchesServerClearedVerification =
        serverClearedVerification &&
        PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS.every((f) => {
            const field = entity.GetFieldByName(f);
            return !field || IsProposalVerificationFieldAtDefault(f, field.Value, false);
        });
    checkGroup(PROPOSAL_VERIFICATION_SERVER_ONLY_FIELDS, inVerificationScope || matchesServerClearedVerification);
    // Decision A50 (Finding 752): allow settlement transaction to copy revealed blind review fields onto the ledger row.
    checkGroup(PROPOSAL_AI_REVIEW_SETTLEMENT_REVEAL_FIELDS, inAIReviewScope || inSettlement);
    checkGroup(['AIReviewerModelID', 'AIReviewedAt'], inAIReviewScope);
    checkGroup(PROPOSAL_AI_REVIEW_RESET_FIELDS, inAIReviewScope || inReviewResetScope);
    checkGroup(['PromotionRoute'], inSettlement || inScoreScope || matchesServerScore);
    checkGroup(['ReviewByDate'], inSettlement || inScoreScope);
    checkGroup(['HumanOverruleReason'], inSettlement || inOverruleScope || inWithdrawScope);

    const dirtyNames = entity.Fields.filter((f) => f.Dirty).map((f) => f.Name);
    const isPureAIReview =
        inAIReviewScope && dirtyNames.length > 0 && dirtyNames.every((n) => AI_REVIEWER_FIELD_SET.has(n));
    const isPureReviewReset =
        inReviewResetScope && dirtyNames.length > 0 && dirtyNames.every((n) => AI_REVIEW_RESET_FIELD_SET.has(n));
    const isPureOverrule =
        inOverruleScope && dirtyNames.length > 0 && dirtyNames.every((n) => OVERRULE_FIELD_SET.has(n));
    const isPureVerification =
        inVerificationScope && dirtyNames.length > 0 && dirtyNames.every((n) => VERIFICATION_FIELD_SET.has(n));

    return {
        Errors: errors,
        IsPureAuthorizedAIReviewUpdate: isPureAIReview,
        IsPureAuthorizedReviewResetUpdate: isPureReviewReset,
        IsPureAuthorizedOverruleUpdate: isPureOverrule,
        IsPureAuthorizedVerificationUpdate: isPureVerification,
    };
}

const DETACHABLE_TARGET_FIELDS: ReadonlySet<string> = new Set(['AppliedGraphConceptID', 'AppliedGraphEdgeID']);
const PROPOSAL_SCORE_SERVER_ONLY_FIELD_SET: ReadonlySet<string> = new Set(PROPOSAL_SCORE_SERVER_ONLY_FIELDS);

export function IsPureScoreStampUpdate(entity: MJAIAgentLearningCycleProposalEntity): boolean {
    let stampedAtLeastOne = false;
    for (const field of entity.Fields) {
        if (!field.Dirty) continue;
        if (!PROPOSAL_SCORE_SERVER_ONLY_FIELD_SET.has(field.Name)) return false;
        stampedAtLeastOne = true;
    }
    return stampedAtLeastOne;
}

export function IsPureTargetDetachUpdate(entity: MJAIAgentLearningCycleProposalEntity): boolean {
    let detachedAtLeastOne = false;
    for (const field of entity.Fields) {
        if (!field.Dirty) continue;
        if (!DETACHABLE_TARGET_FIELDS.has(field.Name) || field.Value != null) return false;
        detachedAtLeastOne = true;
    }
    return detachedAtLeastOne;
}

export function ExtractProposalPayloadGraphId(proposedPayload: string | null | undefined): string | null {
    if (!proposedPayload || proposedPayload.trim().length === 0) return null;
    const parsed = SafeJSONParse<Record<string, string | number | boolean | null | undefined>>(proposedPayload);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const g1 = typeof parsed.graphId === 'string' && parsed.graphId.trim().length > 0 ? parsed.graphId.trim() : null;
    const g2 = typeof parsed.graphID === 'string' && parsed.graphID.trim().length > 0 ? parsed.graphID.trim() : null;
    return g1 ?? g2;
}

/**
 * Findings 728 & 735: verifies against authoritative DB storage (`BypassCache: true`) that
 * the proposal is STILL `'Awaiting Approval'` and has NOT already been AI-reviewed
 * (`AIReviewedAt IS NULL`) before permitting an AI-review stamp update.
 */
export async function ValidateAuthoritativeAIReviewStampInDbAsync(
    entity: MJAIAgentLearningCycleProposalEntity,
    provider: IMetadataProvider | null,
): Promise<ValidationErrorInfo | null> {
    // Finding 754: fail CLOSED when no database provider is available (never silently allow).
    if (!provider || typeof (provider as { RunView?: unknown }).RunView !== 'function') {
        return new ValidationErrorInfo(
            'AIReviewedAt',
            `Cannot verify authoritative stored AIReviewedAt / Status for proposal '${entity.ID}' without a database provider (Finding 754).`,
            entity.AIReviewedAt,
            ValidationErrorType.Failure,
        );
    }
    let readUser = UserCache.Instance.GetSystemUser() ?? entity.ContextCurrentUser ?? null;
    if (!readUser) {
        try {
            readUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
        } catch (err: unknown) {
            LogError(
                `ValidateAuthoritativeAIReviewStampInDbAsync: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`,
            );
            readUser = null;
        }
    }
    if (!readUser) {
        return new ValidationErrorInfo(
            'AIReviewedAt',
            'Unable to resolve user context to verify stored AIReviewedAt / Status before stamping AI review.',
            entity.AIReviewedAt,
            ValidationErrorType.Failure,
        );
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<
        Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status' | 'AIReviewedAt'>
    >(
        {
            EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
            Fields: ['ID', 'Status', 'AIReviewedAt'],
            ExtraFilter: `[ID] = '${EscapeSQLString(entity.ID)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    const stored = res.Success ? res.Results?.[0] : undefined;
    if (!res.Success || !stored) {
        return new ValidationErrorInfo(
            'AIReviewedAt',
            `Unable to verify stored state of proposal '${entity.ID}' before stamping AI review: ${res.ErrorMessage ?? 'row not found'}.`,
            entity.AIReviewedAt,
            ValidationErrorType.Failure,
        );
    }
    if (stored.Status !== 'Awaiting Approval') {
        return new ValidationErrorInfo(
            'Status',
            `Cannot stamp AI review onto proposal '${entity.ID}' because stored Status is '${stored.Status}' (only 'Awaiting Approval' may be reviewed, Finding 735).`,
            entity.Status,
            ValidationErrorType.Failure,
        );
    }
    if (stored.AIReviewedAt != null) {
        return new ValidationErrorInfo(
            'AIReviewedAt',
            `Proposal '${entity.ID}' was already AI-reviewed at ${String(stored.AIReviewedAt)}; re-reviewing is refused (Finding 728).`,
            entity.AIReviewedAt,
            ValidationErrorType.Failure,
        );
    }
    return null;
}

/**
 * Computes and stamps authoritative D29 scoring columns, `SourceTrustCeiling`, `DistinctUserCount`,
 * and D61 `PromotionRoute` onto `entity` on create (Findings 622, 634, 636) or Draft
 * mutation/submission (Findings 623, 636, 639), preserving any previously stored asserted
 * `ScoringSignals` on rescore. Fails closed on any authoritative DB read error.
 */
export async function ComputeAndStampServerScoreAsync(
    entity: MJAIAgentLearningCycleProposalEntity,
    derivedGraphId: string | null,
    provider: IMetadataProvider | null,
): Promise<{
    readonly Snapshot: ServerScoredProposalSnapshot | null;
    readonly D61Policy: D61ProposalPolicyEvaluation | null;
    readonly Error: ValidationErrorInfo | null;
}> {
    if (!provider || !entity.ContextCurrentUser || !entity.ProposalType) {
        return {
            Snapshot: null,
            D61Policy: null,
            Error: new ValidationErrorInfo(
                'ImpactLevel',
                'Cannot compute authoritative D29 proposal score without a metadata provider, user context, and ProposalType.',
                entity.ImpactLevel,
                ValidationErrorType.Failure,
            ),
        };
    }
    try {
        // Finding 639: preserve previously stored asserted signals when rescoring a saved Draft.
        const preservedSignals = entity.IsSaved ? ExtractPreservedAssertedScoringSignals(entity.ConfidenceInputs) : null;
        const { ScoringInput, Facts } = await ResolveCanonProposalScoringInput(
            {
                ProposalID: entity.IsSaved ? entity.ID : null,
                ProposalType: entity.ProposalType,
                GraphID: derivedGraphId,
                SamplerStrategy: entity.SamplerStrategy ?? null,
                AppliedGraphConceptID: entity.AppliedGraphConceptID ?? null,
                AppliedGraphEdgeID: entity.AppliedGraphEdgeID ?? null,
                ProposedPayload: entity.ProposedPayload ?? null,
                ProposerUser: entity.UserID && !UUIDsEqual(entity.UserID, entity.ContextCurrentUser.ID) ? null : entity.ContextCurrentUser,
                ProposerUserID: entity.UserID ?? entity.ContextCurrentUser.ID,
                ReplayWinDelta: entity.ReplayWinDelta ?? null,
                ScoringSignals: preservedSignals,
            },
            entity.ContextCurrentUser,
            provider,
        );
        const d61Policy = EvaluateD61ProposalPolicy({
            SourceKind: Facts.SourceKind,
            HasDocumentSource: Facts.HasDocumentSource,
            DistinctUserCount: Facts.DerivedDistinctUserCount,
            SamplerStrategy: entity.SamplerStrategy,
        });
        if (entity.GetFieldByName('SourceTrustCeiling')) {
            entity.SourceTrustCeiling = Facts.DerivedSourceTrustCeiling;
        }
        if (entity.GetFieldByName('DistinctUserCount')) {
            entity.DistinctUserCount = Facts.DerivedDistinctUserCount;
        }
        if (entity.GetFieldByName('PromotionRoute')) {
            entity.PromotionRoute = d61Policy.DefaultPromotionRoute;
        }
        StampProposalImpactAndConfidence(entity, ScoringInput);
        return {
            Snapshot: {
                ImpactLevel: entity.ImpactLevel,
                ImpactInputs: entity.ImpactInputs,
                ConfidenceScore: entity.ConfidenceScore,
                ConfidenceInputs: entity.ConfidenceInputs,
                SourceTrustCeiling: entity.SourceTrustCeiling,
                DistinctUserCount: entity.DistinctUserCount,
                PromotionRoute: entity.PromotionRoute,
            },
            D61Policy: d61Policy,
            Error: null,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`MJAIAgentLearningCycleProposalEntityServer: server D29 scoring failed closed: ${msg}`);
        return {
            Snapshot: null,
            D61Policy: null,
            Error: new ValidationErrorInfo(
                'ImpactLevel',
                `Failed computing authoritative D29 proposal score: ${msg}`,
                entity.ImpactLevel,
                ValidationErrorType.Failure,
            ),
        };
    }
}
