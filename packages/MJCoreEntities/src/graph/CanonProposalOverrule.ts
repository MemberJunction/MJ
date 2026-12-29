/**
 * @fileoverview Single canonical D41 human-vs-AI overrule & blind-sample classification helpers
 * shared across server settlement, AI reviewer calibration, batch runner, and Angular Review Queue
 * / Fleet View (Findings 595, 596, 739, 740 & 741).
 *
 * Having one definition in `@memberjunction/core-entities` guarantees the UI prompt, Fleet View
 * agreement metrics, autonomy advisor, calibration memory, and server-side settlement enforcement
 * always agree on what constitutes an overrule or agreement.
 *
 * @module @memberjunction/core-entities
 */

import {
    type DatabasePlatform,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { IsValidUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';

/**
 * Strongly typed record shape for the server-only
 * `MJ: AI Agent Proposal Blind Reviews` holdout table (Decision A50 / A52 / Findings 752 & 791).
 */
export interface CanonProposalBlindReviewRecord {
    ID: string;
    ProposalID: string;
    AIReviewerDecision: NonNullable<MJAIAgentLearningCycleProposalEntity['AIReviewerDecision']>;
    AIReviewerRationale: string | null;
    AIReviewerConfidence: number | null;
    RecommendationJSON: string;
    RevealedAt: Date | null;
}

interface BlindSqlExtension {
    ExecuteSQL<T = Record<string, unknown>>(
        sql: string,
        params?: unknown[],
        options?: { isMutation?: boolean; ignoreLogging?: boolean },
        contextUser?: UserInfo,
    ): Promise<Array<T>>;
    PlatformKey?: DatabasePlatform;
    QuoteIdentifier?: (name: string) => string;
    QuoteSchemaAndView?: (schemaName: string, objectName: string) => string;
    BuildParameterPlaceholder?: (index: number) => string;
    SupportsEntityTransactions?: boolean;
    /** Caller-aware `DatabaseProviderBase` transaction scope key (non-null iff caller is inside an active tx, Finding 948). */
    TransactionScopeCacheKey?: string | null;
    /** Real `DatabaseProviderBase` transaction depth (`> 0` inside an active transaction, Finding 931). */
    TransactionDepth?: number;
    /** Real `DatabaseProviderBase` boolean flag (true on PostgreSQL; SQL Server uses `TransactionDepth`). */
    IsInTransaction?: boolean;
}

type BlindSqlProvider = IMetadataProvider & BlindSqlExtension;

function requireBlindSqlProvider(provider: IMetadataProvider | null | undefined, operationLabel: string): BlindSqlProvider {
    if (!provider) {
        throw new Error(
            `Cannot execute ${operationLabel}: metadata provider is required (Decision A50 / Finding 781).`,
        );
    }
    if (!('ExecuteSQL' in provider) || typeof (provider as Partial<BlindSqlExtension>).ExecuteSQL !== 'function') {
        throw new Error(
            `Cannot execute ${operationLabel}: provider lacks ExecuteSQL for server-only '${PROPOSAL_BLIND_REVIEW_ENTITY}' store (Decision A50 / Finding 868).`,
        );
    }
    const sqlProvider = provider as BlindSqlProvider;
    if (sqlProvider.SupportsEntityTransactions !== true) {
        throw new Error(
            `Cannot execute ${operationLabel}: provider must support entity transactions for atomic '${PROPOSAL_BLIND_REVIEW_ENTITY}' access (Decision A50 / Finding 781).`,
        );
    }
    // Findings 931 & 948: prefer caller-aware DatabaseProviderBase.TransactionScopeCacheKey when exposed
    // (inherited by both SQL Server and PostgreSQL providers); fall back to TransactionDepth / IsInTransaction
    // only when TransactionScopeCacheKey is not present, and fail closed if none are exposed.
    const hasScopeKey = 'TransactionScopeCacheKey' in sqlProvider && sqlProvider.TransactionScopeCacheKey !== undefined;
    const hasDepth = typeof sqlProvider.TransactionDepth === 'number';
    const hasFlag = typeof sqlProvider.IsInTransaction === 'boolean';
    if (!hasScopeKey && !hasDepth && !hasFlag) {
        throw new Error(
            `Cannot execute ${operationLabel}: provider does not expose TransactionScopeCacheKey/TransactionDepth/IsInTransaction to verify an active transaction on '${PROPOSAL_BLIND_REVIEW_ENTITY}' (Decision A50 / Finding 931).`,
        );
    }
    const inActiveTx = hasScopeKey
        ? sqlProvider.TransactionScopeCacheKey !== null
        : (hasDepth && (sqlProvider.TransactionDepth ?? 0) > 0) ||
          (hasFlag && sqlProvider.IsInTransaction === true);
    if (!inActiveTx) {
        throw new Error(
            `Cannot execute ${operationLabel}: '${PROPOSAL_BLIND_REVIEW_ENTITY}' must be accessed inside an active entity transaction (Decision A50 / Finding 931).`,
        );
    }
    return sqlProvider;
}

function resolveBlindReviewTableMeta(provider: BlindSqlProvider, operationLabel: string): {
    readonly tableRef: string;
    readonly qCol: (col: string) => string;
    readonly p: (idx: number) => string;
} {
    const entityInfo = provider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY);
    const schema =
        entityInfo?.SchemaName?.trim() ||
        (provider as { ConfigData?: { MJCoreSchemaName?: string } }).ConfigData?.MJCoreSchemaName?.trim();
    if (!schema || typeof provider.QuoteIdentifier !== 'function' || typeof provider.BuildParameterPlaceholder !== 'function') {
        throw new Error(
            `Cannot resolve SQL metadata/quoting for '${PROPOSAL_BLIND_REVIEW_ENTITY}' during ${operationLabel}.`,
        );
    }
    const baseTable = entityInfo?.BaseTable?.trim() || 'AIAgentProposalBlindReview';
    const qCol = (col: string): string => provider.QuoteIdentifier!(col);
    const tableRef =
        typeof provider.QuoteSchemaAndView === 'function'
            ? provider.QuoteSchemaAndView(schema, baseTable)
            : `${qCol(schema)}.${qCol(baseTable)}`;
    const p = (idx: number): string => provider.BuildParameterPlaceholder!(idx);
    return { tableRef, qCol, p };
}

/** Entity name for the server-only D41 blind-sample AI review holdout store (Decision A50 / Finding 752). */
export const PROPOSAL_BLIND_REVIEW_ENTITY = 'MJ: AI Agent Proposal Blind Reviews';

/** Server-only `ProposalType` for D28 expired-Provisional ratification requests (Findings 761 & 762). */
export const RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE: MJAIAgentLearningCycleProposalEntity['ProposalType'] =
    'Ratify Provisional Item';

/** Dedicated `SamplerStrategy` for D28 expired-Provisional ratification requests (Finding 763). */
export const PROVISIONAL_EXPIRY_SAMPLER_STRATEGY: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] =
    'Provisional Expiry';

/** Dedicated server-only `SamplerStrategy` for Wave 8 taxonomy/bundle/Ossie imports (ADV-13 / D48 / MJ#6811). */
export const TAXONOMY_IMPORT_SAMPLER_STRATEGY: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] =
    'Taxonomy Import';

/** Human settlement decision applied to a Canon proposal. */
export type CanonHumanDecisionOutcome = 'Approved' | 'Provisional' | 'Rejected';

/** Derived AI reviewer decision type from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalAIDecision = MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];

/** Derived proposal status type from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalStatusValue = MJAIAgentLearningCycleProposalEntity['Status'];

/** Classification of a proposal's `ReviewBrief` D41 blind-sample marker (Finding 740). */
export type ReviewBriefBlindClassification = 'none' | 'visible' | 'blind' | 'invalid';

/**
 * Canonical proposer self-approval check shared across queue `CanApprove` computation and
 * server-side settlement enforcement (Findings 416, 1087 & 1129; no Owner exemption).
 */
export function IsUserProposerOfProposal(
    proposal: { readonly UserID?: string | null; readonly ProposedPayload?: string | null },
    userId: string | null | undefined,
): boolean {
    if (!userId || userId.trim().length === 0) {
        return false;
    }
    if (proposal.UserID && UUIDsEqual(proposal.UserID, userId)) {
        return true;
    }
    if (!proposal.ProposedPayload) {
        return false;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(proposal.ProposedPayload);
    const payloadProposerId = typeof parsed?.['proposedByUserId'] === 'string' ? parsed['proposedByUserId'] : null;
    return Boolean(payloadProposerId && UUIDsEqual(payloadProposerId, userId));
}

/**
 * Single canonical D41 overrule predicate (Finding 741):
 * - If `aiDecision` is null/undefined, returns `false` (no AI recommendation to overrule).
 * - Approving (`'Approved'` or `'Provisional'`) overrules `'Reject'` OR `'Needs Revision'`.
 * - Rejecting (`'Rejected'`) overrules `'Approve'` (agrees with `'Reject'` or `'Needs Revision'`).
 */
export function IsHumanDecisionOverrulingAI(
    aiDecision: CanonProposalAIDecision | undefined,
    humanDecision: CanonHumanDecisionOutcome,
): boolean {
    if (!aiDecision) {
        return false;
    }
    if (humanDecision === 'Rejected') {
        return aiDecision === 'Approve';
    }
    return aiDecision === 'Reject' || aiDecision === 'Needs Revision';
}

/**
 * Single canonical D41 agreement predicate (Finding 741):
 * Returns `false` when `aiDecision` is absent; otherwise exact complement of
 * {@link IsHumanDecisionOverrulingAI}.
 */
export function DidAIReviewerAgreeWithDecision(
    aiDecision: CanonProposalAIDecision | undefined,
    humanDecision: CanonHumanDecisionOutcome,
): boolean {
    if (!aiDecision) {
        return false;
    }
    return !IsHumanDecisionOverrulingAI(aiDecision, humanDecision);
}

/**
 * Maps a persisted proposal `Status` to a settled human decision outcome (`'Approved'` or `'Rejected'`),
 * returning `null` for unsettled or withdrawn (`Draft`, `Awaiting Approval`, `Rolled Back`, etc.) rows.
 */
export function MapProposalStatusToHumanDecision(
    status: CanonProposalStatusValue | null | undefined,
): 'Approved' | 'Rejected' | null {
    if (status === 'Approved' || status === 'Applied') {
        return 'Approved';
    }
    if (status === 'Rejected') {
        return 'Rejected';
    }
    return null;
}

/**
 * Classifies a stored `ReviewBrief` string for D41 blind-sample enforcement and calibration (Finding 740):
 * - `'none'` when null/empty/whitespace (no brief stored yet).
 * - `'invalid'` when non-empty text fails JSON parsing or is not a JSON object (security hooks MUST fail closed!).
 * - `'blind'` when parsed JSON has `IsRecommendationHidden === true`.
 * - `'visible'` when parsed JSON is a valid object without `IsRecommendationHidden === true`.
 */
export function ClassifyReviewBriefBlindSample(
    reviewBriefJson: string | null | undefined,
): ReviewBriefBlindClassification {
    if (reviewBriefJson == null || typeof reviewBriefJson !== 'string') {
        return 'none';
    }
    const trimmed = reviewBriefJson.trim();
    if (trimmed.length === 0) {
        return 'none';
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'invalid';
    }
    return parsed['IsRecommendationHidden'] === true ? 'blind' : 'visible';
}

/** Minimal settled proposal shape evaluated by {@link EvaluateHumanAIAgreement} (Finding 753). */
export interface HumanAgreementProposalInput {
    readonly Status: CanonProposalStatusValue | null | undefined;
    readonly AIReviewerDecision: CanonProposalAIDecision | undefined;
    readonly ReviewBrief?: string | null;
    readonly ApprovalRequestID?: string | null;
    readonly PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'] | null;
}

/** Result of {@link EvaluateHumanAIAgreement} — single canonical definition across Fleet View, Calibration, and Batch Advisor (Finding 753). */
export interface HumanSettledProposalEvaluation {
    /** True ONLY when a human person (not Policy / AI Reviewer auto-promotion) settled this proposal. */
    readonly IsHumanSettled: boolean;
    /** True when the proposal's `ReviewBrief` was flagged as a D41 blind sample (`IsRecommendationHidden === true`). */
    readonly IsBlindSample: boolean;
    /** Settled outcome (`'Approved'` or `'Rejected'`) when human-settled, otherwise `null`. */
    readonly HumanOutcome: 'Approved' | 'Rejected' | null;
    /** `true` if human agreed with AI, `false` if human overruled AI, `null` when not human-settled or no AI decision exists. */
    readonly AgreedWithAI: boolean | null;
}

/**
 * Determines whether a settled proposal was decided by a **person** rather than automatic policy /
 * AI Reviewer promotion or the MJ system user (Findings 753 & 787):
 * - Any row with `PromotionRoute === 'Approved by Policy'` is auto-promoted -> `false`.
 * - When `responseByUserId` is explicitly supplied, requires a non-empty user ID that is NOT
 *   `systemUserId` (if provided).
 * - When `humanSettledRequestIds` (loaded from `MJ: AI Agent Requests WHERE ResponseByUserID IS NOT NULL`
 *   excluding the system user) is supplied, requires `proposal.ApprovalRequestID` to be in that set.
 * - Never falls back to `PromotionRoute` label alone when request evidence was not supplied (Finding 787).
 */
export function IsProposalHumanSettled(
    proposal: Pick<HumanAgreementProposalInput, 'ApprovalRequestID' | 'PromotionRoute'>,
    humanSettledRequestIds?: ReadonlySet<string> | UUIDSet | null,
    responseByUserId?: string | null,
    systemUserId?: string | null,
): boolean {
    if (proposal.PromotionRoute === 'Approved by Policy') {
        return false;
    }
    if (responseByUserId !== undefined) {
        const trimmedUser = typeof responseByUserId === 'string' ? responseByUserId.trim() : '';
        if (trimmedUser.length === 0) {
            return false;
        }
        if (systemUserId && UUIDsEqual(trimmedUser, systemUserId)) {
            return false;
        }
        return true;
    }
    if (humanSettledRequestIds) {
        const reqId = proposal.ApprovalRequestID?.trim() ?? '';
        if (!reqId) {
            return false;
        }
        return humanSettledRequestIds instanceof UUIDSet
            ? humanSettledRequestIds.Has(reqId)
            : humanSettledRequestIds.has(reqId);
    }
    return false;
}

/**
 * Single canonical D41 "a person agreed with the AI reviewer" predicate shared by Fleet View,
 * AI Reviewer calibration, and the batch Autonomy Suggestion Advisor (Findings 739, 741, 753 & 787).
 *
 * Auto-promoted rows and system-user settlements always yield `IsHumanSettled: false, AgreedWithAI: null`
 * and are excluded from both visible and blind human-AI agreement rates.
 */
export function EvaluateHumanAIAgreement(
    proposal: HumanAgreementProposalInput,
    options?: {
        readonly HumanSettledRequestIds?: ReadonlySet<string> | UUIDSet | null;
        readonly ResponseByUserID?: string | null;
        readonly SystemUserID?: string | null;
    },
): HumanSettledProposalEvaluation {
    const isBlind = ClassifyReviewBriefBlindSample(proposal.ReviewBrief) === 'blind';
    const outcome = MapProposalStatusToHumanDecision(proposal.Status);
    if (!outcome) {
        return { IsHumanSettled: false, IsBlindSample: isBlind, HumanOutcome: null, AgreedWithAI: null };
    }
    const isHuman = IsProposalHumanSettled(
        proposal,
        options?.HumanSettledRequestIds,
        options?.ResponseByUserID,
        options?.SystemUserID,
    );
    if (!isHuman) {
        return { IsHumanSettled: false, IsBlindSample: isBlind, HumanOutcome: null, AgreedWithAI: null };
    }
    if (!proposal.AIReviewerDecision) {
        return { IsHumanSettled: true, IsBlindSample: isBlind, HumanOutcome: outcome, AgreedWithAI: null };
    }
    return {
        IsHumanSettled: true,
        IsBlindSample: isBlind,
        HumanOutcome: outcome,
        AgreedWithAI: DidAIReviewerAgreeWithDecision(proposal.AIReviewerDecision, outcome),
    };
}

/**
 * Builds the server-only holdout JSON persisted in `AIAgentProposalBlindReview.RecommendationJSON`
 * (Decision A50 / Findings 752 & 773), withholding `Recommendation`, `CaseFor`, and `CaseAgainst`
 * together until the steward settles the blind-sampled proposal.
 */
export function BuildBlindReviewHoldoutJSON(
    recommendation: unknown,
    caseFor?: readonly string[] | null,
    caseAgainst?: readonly string[] | null,
): string {
    return JSON.stringify({
        Recommendation: recommendation ?? null,
        CaseFor: Array.isArray(caseFor) ? [...caseFor] : [],
        CaseAgainst: Array.isArray(caseAgainst) ? [...caseAgainst] : [],
    });
}

/**
 * Redacts an unsettled blind-sample `ReviewBrief` JSON string server-side (Findings 752 & 773)
 * so `CaseFor`, `CaseAgainst`, `Recommendation`, and `DisplayedRecommendation` are completely
 * absent from any payload sent to stewards before settlement.
 * Fails closed on malformed JSON (`'invalid'`), returning a minimal hidden marker.
 */
export function RedactUnsettledBlindReviewBrief(
    reviewBriefJson: string | null | undefined,
): string | null {
    if (reviewBriefJson == null) {
        return null;
    }
    const kind = ClassifyReviewBriefBlindSample(reviewBriefJson);
    if (kind === 'none' || kind === 'visible') {
        return reviewBriefJson;
    }
    if (kind === 'invalid') {
        return JSON.stringify({ IsRecommendationHidden: true, DisplayedRecommendation: null });
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(reviewBriefJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return JSON.stringify({ IsRecommendationHidden: true, DisplayedRecommendation: null });
    }
    const sanitized: Record<string, unknown> = { ...parsed };
    delete sanitized['CaseFor'];
    delete sanitized['CaseAgainst'];
    sanitized['IsRecommendationHidden'] = true;
    sanitized['Recommendation'] = null;
    sanitized['DisplayedRecommendation'] = null;
    return JSON.stringify(sanitized);
}

/**
 * Splices a revealed blind-sample holdout payload back into a proposal's `ReviewBrief` JSON inside
 * the settlement transaction (Decision A50 / Findings 752 & 773), preserving `IsRecommendationHidden: true`
 * and `DisplayedRecommendation: null` so audit analytics retain that the human reviewed blind while
 * restoring `Recommendation`, `CaseFor`, and `CaseAgainst` after settlement.
 * Supports both the Finding 773 envelope `{ Recommendation, CaseFor, CaseAgainst }` and legacy bare
 * recommendation objects.
 */
export function SpliceBlindRecommendationIntoReviewBrief(
    reviewBriefJson: string | null | undefined,
    recommendationJson: string,
): string {
    const parsedHoldout = SafeJSONParse<Record<string, unknown>>(recommendationJson);
    const isEnvelope =
        parsedHoldout !== null &&
        typeof parsedHoldout === 'object' &&
        !Array.isArray(parsedHoldout) &&
        'Recommendation' in parsedHoldout &&
        ('CaseFor' in parsedHoldout || 'CaseAgainst' in parsedHoldout);

    const revealedRecommendation = isEnvelope ? (parsedHoldout['Recommendation'] ?? null) : (parsedHoldout ?? null);
    const revealedCaseFor =
        isEnvelope && Array.isArray(parsedHoldout['CaseFor'])
            ? parsedHoldout['CaseFor'].filter((s): s is string => typeof s === 'string')
            : undefined;
    const revealedCaseAgainst =
        isEnvelope && Array.isArray(parsedHoldout['CaseAgainst'])
            ? parsedHoldout['CaseAgainst'].filter((s): s is string => typeof s === 'string')
            : undefined;

    const parsedBrief = reviewBriefJson ? SafeJSONParse<Record<string, unknown>>(reviewBriefJson) : null;
    const baseBrief: Record<string, unknown> =
        parsedBrief && typeof parsedBrief === 'object' && !Array.isArray(parsedBrief) ? { ...parsedBrief } : {};
    return JSON.stringify({
        ...baseBrief,
        ...(revealedCaseFor !== undefined ? { CaseFor: revealedCaseFor } : {}),
        ...(revealedCaseAgainst !== undefined ? { CaseAgainst: revealedCaseAgainst } : {}),
        IsRecommendationHidden: true,
        Recommendation: revealedRecommendation,
        DisplayedRecommendation: null,
    });
}

/**
 * Appends a D28 Provisional ratification extension reason into `ReviewBrief.ProvisionalExtensions`
 * (Finding 785) so extension rationale is preserved without polluting `HumanOverruleReason` (which
 * belongs strictly to D41 AI-recommendation overrules).
 */
export function AppendProvisionalExtensionReasonToReviewBrief(
    reviewBriefJson: string | null | undefined,
    extensionReason: string,
    extendedAtIso: string,
): string {
    const trimmedReason = extensionReason.trim();
    const entry = { Reason: trimmedReason, ExtendedAt: extendedAtIso };
    const parsedBrief = reviewBriefJson ? SafeJSONParse<Record<string, unknown>>(reviewBriefJson) : null;
    if (parsedBrief && typeof parsedBrief === 'object' && !Array.isArray(parsedBrief)) {
        const existing = Array.isArray(parsedBrief['ProvisionalExtensions'])
            ? parsedBrief['ProvisionalExtensions']
            : [];
        return JSON.stringify({
            ...parsedBrief,
            ProvisionalExtensions: [...existing, entry],
        });
    }
    return JSON.stringify({
        ProvisionalExtensions: [entry],
    });
}

/** Revealed blind-sample AI reviewer payload returned by {@link RevealBlindReviewInTx}. */
export interface RevealedBlindReviewPayload {
    readonly AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly AIReviewerRationale: string | null;
    readonly AIReviewerConfidence: number | null;
    readonly ReviewBrief: string;
}

/**
 * Decision A50 / A52 (Findings 752, 771, 781 & 868): inserts the withheld blind-sample AI review
 * row into `AIAgentProposalBlindReview` inside the active entity transaction using parameterized
 * `ExecuteSQL`. Fails closed when entity metadata, `ExecuteSQL`, or transaction support is missing.
 */
export async function InsertBlindReviewInTx(params: {
    readonly ProposalID: string;
    readonly AIReviewerDecision: NonNullable<MJAIAgentLearningCycleProposalEntity['AIReviewerDecision']>;
    readonly AIReviewerRationale: string;
    readonly AIReviewerConfidence: number;
    readonly RecommendationJSON: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<void> {
    const { ProposalID, ContextUser, Provider } = params;
    const sqlProvider = requireBlindSqlProvider(Provider, `blind review insert for proposal '${ProposalID}'`);
    if (!sqlProvider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY)) {
        throw new Error(
            `Cannot store blind review for proposal '${ProposalID}': '${PROPOSAL_BLIND_REVIEW_ENTITY}' entity metadata is unavailable (Decision A50 / Finding 781).`,
        );
    }
    if (!IsValidUUID(ProposalID)) {
        throw new Error(`Invalid ProposalID '${ProposalID}' when storing blind review (Decision A50).`);
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(sqlProvider)) ?? ContextUser;
    const { tableRef, qCol, p } = resolveBlindReviewTableMeta(sqlProvider, 'blind review insert');
    const insertSql =
        `INSERT INTO ${tableRef} ` +
        `(${qCol('ProposalID')}, ${qCol('AIReviewerDecision')}, ${qCol('AIReviewerRationale')}, ${qCol('AIReviewerConfidence')}, ${qCol('RecommendationJSON')}) ` +
        `VALUES (${p(0)}, ${p(1)}, ${p(2)}, ${p(3)}, ${p(4)})`;
    await sqlProvider.ExecuteSQL(
        insertSql,
        [
            ProposalID,
            params.AIReviewerDecision,
            params.AIReviewerRationale,
            params.AIReviewerConfidence,
            params.RecommendationJSON,
        ],
        { isMutation: true, ignoreLogging: true },
        systemUser,
    );
}

/**
 * Decision A50 / A52 (Findings 752, 771, 781, 806 & 868): for blind-sampled proposals
 * (`ClassifyReviewBriefBlindSample === 'blind'`), locks and reads the withheld row from
 * `AIAgentProposalBlindReview` inside the settlement transaction, stamps `RevealedAt`, and returns
 * the revealed fields + spliced `ReviewBrief`.
 *
 * Fails closed (throws) when:
 * - `ReviewBrief` is unparseable JSON and `aiReviewedAt` is set (Finding 806) — never silently treats
 *   a corrupted brief as "not blind";
 * - provider, `ExecuteSQL`, transaction support, entity metadata, or the blind vault row is missing.
 * Returns `null` immediately for verified non-blind proposals.
 */
export async function RevealBlindReviewInTx(
    proposalID: string,
    lockedReviewBrief: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    aiReviewedAt?: Date | string | null,
): Promise<RevealedBlindReviewPayload | null> {
    const classification = ClassifyReviewBriefBlindSample(lockedReviewBrief);
    if (classification === 'invalid' && aiReviewedAt != null) {
        throw new Error(
            `Cannot settle proposal '${proposalID}': ReviewBrief is unparseable JSON while AIReviewedAt is set; refusing to assume non-blind (Decision A50 / Finding 806).`,
        );
    }
    if (classification !== 'blind') {
        return null;
    }
    const sqlProvider = requireBlindSqlProvider(provider, `blind review reveal for proposal '${proposalID}'`);
    if (!sqlProvider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY)) {
        throw new Error(
            `Cannot settle blind-sampled proposal '${proposalID}': '${PROPOSAL_BLIND_REVIEW_ENTITY}' entity metadata is unavailable (Decision A50 / Finding 781).`,
        );
    }
    if (!IsValidUUID(proposalID)) {
        throw new Error(`Invalid ProposalID '${proposalID}' during blind review reveal (Decision A50).`);
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(sqlProvider)) ?? contextUser;
    const { tableRef, qCol, p } = resolveBlindReviewTableMeta(sqlProvider, 'blind review reveal');
    const cols = [
        qCol('ID'),
        qCol('AIReviewerDecision'),
        qCol('AIReviewerRationale'),
        qCol('AIReviewerConfidence'),
        qCol('RecommendationJSON'),
    ].join(', ');
    const selectSql =
        sqlProvider.PlatformKey === 'postgresql'
            ? `SELECT ${cols} FROM ${tableRef} WHERE ${qCol('ProposalID')} = ${p(0)} FOR UPDATE`
            : `SELECT ${cols} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${qCol('ProposalID')} = ${p(0)}`;
    const rows = await sqlProvider.ExecuteSQL<{
        ID: string;
        AIReviewerDecision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
        AIReviewerRationale: string | null;
        AIReviewerConfidence: number | null;
        RecommendationJSON: string;
    }>(selectSql, [proposalID], { isMutation: false, ignoreLogging: true }, systemUser);
    const blindRow = Array.isArray(rows) ? rows[0] : undefined;
    if (!blindRow) {
        throw new Error(
            `Cannot settle blind-sampled proposal '${proposalID}': server-only blind review record is missing from '${PROPOSAL_BLIND_REVIEW_ENTITY}' (Decision A50 / Finding 781).`,
        );
    }
    const updateSql = `UPDATE ${tableRef} SET ${qCol('RevealedAt')} = ${p(0)} WHERE ${qCol('ID')} = ${p(1)}`;
    await sqlProvider.ExecuteSQL(
        updateSql,
        [new Date(), blindRow.ID],
        { isMutation: true, ignoreLogging: true },
        systemUser,
    );
    return {
        AIReviewerDecision: blindRow.AIReviewerDecision,
        AIReviewerRationale: blindRow.AIReviewerRationale ?? null,
        AIReviewerConfidence: blindRow.AIReviewerConfidence != null ? Number(blindRow.AIReviewerConfidence) : null,
        ReviewBrief: SpliceBlindRecommendationIntoReviewBrief(lockedReviewBrief, blindRow.RecommendationJSON),
    };
}
