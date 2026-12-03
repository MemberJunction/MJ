/**
 * @fileoverview Single authoritative DB/metadata fact resolver shared by:
 * - Slice 5.1 D29 Impact & Confidence Scorer ({@link ResolveCanonProposalScoringInput})
 * - Slice 5.3 Promotion Router, Proposal Ledger & Entity Servers ({@link ResolveAuthoritativeProposalFacts})
 *
 * Security & fail-closed invariants (Findings 587, 591, 624, 625, 627, 630, 631, 634-638, 652-654):
 * 1. Impact, D32, and D61 facts (`ConceptTypeName`, `DependentCount`, `ContradictsApproved`,
 *    `SupersedesApproved`, `ExternalAudienceGraph`, `AllowAutoApprovalForExternalAudience`,
 *    `DerivedSourceTrustCeiling`, `DerivedDistinctUserCount`, `SourceKind`, `HasDocumentSource`,
 *    `AuthorityTierRank`) are derived strictly from stored DB rows — NEVER from caller hints or
 *    payload `authorityTierId`.
 * 2. All DB lookups run as the system user (`WellKnownUserSource.Instance.GetSystemUser`) and
 *    fail closed (log error and throw) on missing system user, failed `InnerLoad`, or failed
 *    `RunView`. Independent reads are batched via `RunViews`.
 * 3. External-audience policy fails closed per A44: MJ has no stored principal-internal flag on
 *    `MJ: Roles` / `MJ: Users` today (proposed future schema addition: `IsInternal` bit default 0),
 *    so until that exists any graph without an explicit human-approved `'Graph:ExternalAudience'`
 *    row (`Mode = 'Auto' | 'Auto With Audit'`) is treated as external for D32.
 * 4. `DependentCount` counts incoming/undirected structural dependents only (excluding provenance,
 *    conflict/lifecycle edges, and the concept's own outgoing `DependsOn` edges).
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
} from '../generated/entity_subclasses';
import {
    type CanonScorerProposalType,
    type CanonScorerSourceTrustCeiling,
    type ProposalConfidenceSignalProvenanceMap,
    type ProposalScoringInput,
} from './CanonProposalScorer';
import {
    ResolveProposalSourceFactsOrThrow,
    type PendingProposalSourceRef,
} from './CanonProposalSourceFactsResolver';
import type { CanonSourceKind } from './GraphOverlayConfig';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';

const CONTRADICTS_EDGE_TYPE_LOWER = 'contradicts';
const SUPERSEDES_EDGE_TYPE_LOWER = 'supersedes';

/**
 * Reserved `MJ: Graph Decision Classes.DecisionClass` key governing external-audience exposure
 * and auto-approval opt-in on a graph (Findings 591 & 637 / D32 / A44).
 *
 * Because it lives in `MJ: Graph Decision Classes`, `MJGraphDecisionClassEntityServer` (Frozen
 * Test #12) ensures ONLY a direct human client request from an `Owner` or per-graph `Approve`
 * holder can create or modify it:
 * - Missing row or `Mode = 'Review'` -> graph is treated as external-audience; D32 blocks auto-approval.
 * - `Mode = 'Auto' | 'Auto With Audit'` -> explicit human steward opt-in allowing auto-approval.
 */
export const GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS = 'Graph:ExternalAudience';

/**
 * Edge types excluded from downstream `DependentCount` (Findings 630 & 653):
 * - `'SourcedFrom'`: upstream evidence provenance (not a downstream dependent)
 * - `'Contradicts'` / `'Supersedes'`: conflict/lifecycle markers tracked separately by D32
 * Outgoing `'DependsOn'` edges (`SourceRecordID = conceptId`) are also excluded so a concept's
 * own upstream dependencies do not inflate its downstream dependent count.
 */
export const NON_DEPENDENT_EDGE_TYPES = ['SourcedFrom', 'Contradicts', 'Supersedes'] as const;

/** Minimum distinct corroborating users required to offer an `EmployeeStatement` proposal without document backing (D61). */
export const MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS = 2; // D61 requires >= 2 distinct users when no document source backs an employee statement

/**
 * Proposal types that operate on an existing `MJ: Graph Concepts` row and therefore MUST supply
 * relational `AppliedGraphConceptID` rather than a payload-only `conceptId` (Finding 624).
 */
export const PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET: ReadonlySet<CanonScorerProposalType> = new Set([
    'Revise Concept',
    'Update Concept Profile',
    'Deprecate Concept',
    'Add Synonym',
]);

/** Proposal types that supersede or alter an existing `Approved` concept/note (Finding 625). */
export const SUPERSEDING_PROPOSAL_TYPES: ReadonlySet<CanonScorerProposalType> = new Set([
    'Deprecate Concept',
    'Supersede Notes',
    'Revise Concept',
    'Update Concept Profile',
]);

/** Authority tier rank thresholds mapping `MJ: Graph Authority Tiers` to D61 source kinds (Finding 591). */
const AUTHORITY_TIER_RANK_ORGANIZING_POLICY = 80; // Bylaws (100) & Board Policy (80)
const AUTHORITY_TIER_RANK_PROCESS_DOC = 40; // Executive SOP (60) & Department Practice (40)
const AUTHORITY_TIER_RANK_GENERAL_REFERENCE = 20; // Reference (20); Inferred (10) / unranked -> EmployeeStatement

/** Input to {@link IsProposalEligibleForApprovalOffering} (D61). */
export interface ApprovalOfferingEligibilityInput {
    readonly SourceKind: CanonSourceKind;
    readonly HasDocumentSource?: boolean | null;
    readonly DistinctUserCount?: number | null;
}

/** Result of {@link IsProposalEligibleForApprovalOffering} (D61). */
export interface ApprovalOfferingEligibilityResult {
    readonly Eligible: boolean;
    readonly RequiredBacking: 'None' | 'DocumentOrCrossUser';
    readonly Reason: string;
}

/** Single canonical D61 policy verdict shared by Ledger, Entity Server, and Promotion Router (Finding 636). */
export interface D61ProposalPolicyEvaluation {
    readonly EligibleForApprovalOffering: boolean;
    readonly DefaultPromotionRoute: NonNullable<MJAIAgentLearningCycleProposalEntity['PromotionRoute']>;
    readonly OfferingReason: string;
}

/**
 * Optional caller/extractor confidence hints (Finding 625).
 * Strictly limited to asserted confidence signals — NEVER accepted for Impact, D32, or D61 facts.
 */
export interface CanonProposalScoringSignals {
    /** Extractor/model-reported confidence in `[0, 1]` (recorded as `'Asserted'` provenance). */
    readonly ExtractionConfidence?: number | null;
    /** Number of independent proposer models agreeing on the claim (recorded as `'Asserted'` unless stored). */
    readonly CrossModelAgreementCount?: number | null;
    /** Whether the claim came from a single high-temperature outlier generator (`'Asserted'` unless stored). */
    readonly IsSingleModelOutlier?: boolean | null;
    /** Optional historical human-AI agreement rate for this class (`'Asserted'`). */
    readonly ClassHistoricalAgreementRate?: number | null;
}

/** Parameters to {@link ResolveAuthoritativeProposalFacts} and {@link ResolveCanonProposalScoringInput}. */
export interface ResolveProposalScoringInputParams {
    readonly ProposalID?: string | null;
    readonly ProposalType: CanonScorerProposalType;
    readonly GraphID?: string | null;
    /** Optional legacy hint; authoritative trust is ALWAYS derived from stored source rows (Finding 634). */
    readonly SourceTrustCeiling?: CanonScorerSourceTrustCeiling | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ProposedPayload?: Record<string, unknown> | string | null;
    /** Unsaved sources being attached in the same `RecordCanonProposal` transaction. */
    readonly PendingSources?: readonly PendingProposalSourceRef[] | null;
    /** Optional stored row values for locked verification columns (Finding 638). */
    readonly StoredCrossModelAgreementCount?: number | null;
    readonly StoredIsSingleModelOutlier?: boolean | null;
    /** Optional legacy hint; authoritative count is ALWAYS derived from stored source rows (Finding 636). */
    readonly DistinctUserCount?: number | null;
    readonly ReplayWinDelta?: number | null;
    readonly ScoringSignals?: CanonProposalScoringSignals | null;
}

/** Graph-level external-audience exposure & human opt-in policy (Findings 591 & 637 / D32 / A44). */
export interface GraphExternalAudiencePolicy {
    /** True for D32 fail-closed whenever no explicit human-approved opt-in exists (or row is present). */
    readonly ExternalAudienceGraph: boolean;
    readonly AllowAutoApprovalForExternalAudience: boolean;
    /** True only when a `'Graph:ExternalAudience'` row explicitly marks the graph `'Review'`. */
    readonly ExplicitExternalAudienceGraph: boolean;
}

/** Complete authoritative DB facts resolved for one proposal (shared by Scorer, Router, Ledger, Entity Servers). */
export interface AuthoritativeProposalFacts {
    readonly GraphID: string | null;
    readonly ConceptTypeName: string | null;
    readonly AuthorityTierName: string | null;
    readonly AuthorityTierRank: number | null;
    readonly TargetConceptStatus: MJGraphConceptEntity['Status'] | null;
    readonly TargetEdgeTypeName: string | null;
    readonly TargetEdgeStatus: MJGraphEdgeEntity['Status'] | null;
    readonly TargetEdgeTouchesApprovedConcept: boolean;
    readonly DependentCount: number;
    readonly ContradictsApproved: boolean;
    readonly SupersedesApproved: boolean;
    readonly ExternalAudienceGraph: boolean;
    readonly AllowAutoApprovalForExternalAudience: boolean;
    readonly ExplicitExternalAudienceGraph: boolean;
    readonly SourceKind: CanonSourceKind;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly HasDocumentSource: boolean;
    readonly DerivedSourceTrustCeiling: CanonScorerSourceTrustCeiling;
    readonly DerivedDistinctUserCount: number;
    readonly EvidenceSourceCount: number;
    readonly SourcesVerifiedFromDb: boolean;
}

interface ProviderWithRunView extends IMetadataProvider {
    RunView?: unknown;
    RunViews?: unknown;
}

function canRunView(provider: IMetadataProvider): boolean {
    return typeof (provider as ProviderWithRunView).RunView === 'function';
}

function parsePayloadObject(raw: Record<string, unknown> | string | null | undefined): Record<string, unknown> | null {
    if (!raw) {
        return null;
    }
    if (typeof raw === 'string') {
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    return Array.isArray(raw) ? null : raw;
}

function readStringField(obj: Record<string, unknown> | null, keys: readonly string[]): string | null {
    if (!obj) {
        return null;
    }
    for (const key of keys) {
        const value = obj[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return null;
}

function readNumericField(obj: Record<string, unknown> | null, keys: readonly string[]): number | null {
    if (!obj) {
        return null;
    }
    for (const key of keys) {
        const value = obj[key];
        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }
    }
    return null;
}

/**
 * Pure D61 backing check: determines whether a proposal may be offered for approval.
 * `EmployeeStatement` proposals are proposal-only (`Eligible: false`) until backed by at least
 * one document source OR `DistinctUserCount >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS` (`2`).
 */
export function IsProposalEligibleForApprovalOffering(
    input: ApprovalOfferingEligibilityInput,
): ApprovalOfferingEligibilityResult {
    if (input.SourceKind !== 'EmployeeStatement') {
        return {
            Eligible: true,
            RequiredBacking: 'None',
            Reason: `SourceKind '${input.SourceKind}' is eligible for approval offering.`,
        };
    }
    const hasDoc = input.HasDocumentSource === true;
    const distinctUsers =
        input.DistinctUserCount != null && Number.isFinite(input.DistinctUserCount)
            ? Math.max(0, Math.floor(input.DistinctUserCount))
            : 0;
    if (hasDoc || distinctUsers >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS) {
        return {
            Eligible: true,
            RequiredBacking: 'DocumentOrCrossUser',
            Reason: hasDoc
                ? 'EmployeeStatement proposal is backed by at least one document source.'
                : `EmployeeStatement proposal is corroborated by ${distinctUsers} distinct users (>= ${MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS}).`,
        };
    }
    return {
        Eligible: false,
        RequiredBacking: 'DocumentOrCrossUser',
        Reason: `EmployeeStatement proposals require backing by at least one document source or at least ${MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS} distinct users before approval offering (D61).`,
    };
}

/**
 * Single authoritative D61 source-kind routing & offering rule shared across `RecordCanonProposal`,
 * `MJAIAgentLearningCycleProposalEntityServer`, and `EvaluatePromotionRoute` (Finding 636).
 */
export function EvaluateD61ProposalPolicy(input: {
    readonly SourceKind: CanonSourceKind;
    readonly HasDocumentSource?: boolean | null;
    readonly DistinctUserCount?: number | null;
}): D61ProposalPolicyEvaluation {
    const offering = IsProposalEligibleForApprovalOffering(input);
    if (!offering.Eligible) {
        return {
            EligibleForApprovalOffering: false,
            DefaultPromotionRoute: 'Human',
            OfferingReason: offering.Reason,
        };
    }
    if (input.SourceKind === 'OrganizingPolicy') {
        return {
            EligibleForApprovalOffering: true,
            DefaultPromotionRoute: 'Named Owner',
            OfferingReason: offering.Reason,
        };
    }
    if (input.SourceKind === 'ProcessDocumentation') {
        return {
            EligibleForApprovalOffering: true,
            DefaultPromotionRoute: 'Provisional',
            OfferingReason: offering.Reason,
        };
    }
    return {
        EligibleForApprovalOffering: true,
        DefaultPromotionRoute: 'Human',
        OfferingReason: offering.Reason,
    };
}

/**
 * Resolves the authoritative system user via {@link WellKnownUserSource}.
 * Fails closed (logs error and throws) when unavailable — NEVER falls back to `contextUser`
 * whose row/field security could hide dependents or external-audience grants (Finding 627).
 */
export async function ResolveSystemReadUserOrThrow(provider: IMetadataProvider): Promise<UserInfo> {
    let systemUser: UserInfo | null | undefined;
    try {
        systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonProposalScoringInputsResolver: failed resolving system user: ${msg}`);
        throw new Error(`Failed resolving system user for authoritative Canon governance read: ${msg}`);
    }
    if (!systemUser?.ID) {
        const msg = 'System user is unavailable; refusing authoritative Canon governance read rather than falling back to caller context.';
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    return systemUser;
}

/**
 * Maps an `MJ: Graph Authority Tiers` name/rank to the default D61 {@link CanonSourceKind}
 * when no explicit `GraphOverlay.SourceKind` is configured on a linked Content Source (Finding 591).
 */
export function DeriveDefaultSourceKindFromAuthorityTier(
    tierName: string | null | undefined,
    tierRank: number | null | undefined,
    hasDocumentSource: boolean,
    hasEmployeeStatementSource = false,
): CanonSourceKind {
    const normName = tierName?.trim().toLowerCase() ?? '';
    if (normName === 'bylaws' || normName === 'board policy') {
        return 'OrganizingPolicy';
    }
    if (normName === 'executive sop' || normName === 'department practice') {
        return 'ProcessDocumentation';
    }
    if (normName === 'reference') {
        return 'GeneralReference';
    }
    if (normName === 'inferred') {
        return !hasDocumentSource && hasEmployeeStatementSource ? 'EmployeeStatement' : 'GeneralReference';
    }
    if (typeof tierRank === 'number' && Number.isFinite(tierRank)) {
        if (tierRank >= AUTHORITY_TIER_RANK_ORGANIZING_POLICY) {
            return 'OrganizingPolicy';
        }
        if (tierRank >= AUTHORITY_TIER_RANK_PROCESS_DOC) {
            return 'ProcessDocumentation';
        }
        if (tierRank >= AUTHORITY_TIER_RANK_GENERAL_REFERENCE) {
            return 'GeneralReference';
        }
    }
    if (!hasDocumentSource && hasEmployeeStatementSource) {
        return 'EmployeeStatement';
    }
    return 'GeneralReference';
}

/**
 * Resolves graph-level D32 external-audience exposure & opt-in strictly from stored graph records
 * (`MJ: Graph Decision Classes` `'Graph:ExternalAudience'`), failing CLOSED whenever no explicit
 * human-approved row exists or `RunView` is unavailable (Findings 591, 627, 637 / A44).
 *
 * MemberJunction currently has no stored principal-internal boolean on `MJ: Roles` or `MJ: Users`
 * (proposed schema addition: `IsInternal` bit default `0`). Until that exists, every graph without
 * a direct-human-approved `'Graph:ExternalAudience'` row (`Mode = 'Auto' | 'Auto With Audit'`) is
 * treated as external for D32.
 */
export async function ResolveGraphExternalAudiencePolicy(
    graphId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<GraphExternalAudiencePolicy> {
    const trimmedGraphId = graphId?.trim() ?? '';
    if (!trimmedGraphId || !canRunView(provider) || !provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY)) {
        return {
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
            ExplicitExternalAudienceGraph: false,
        };
    }
    const safeGraphId = EscapeSQLString(trimmedGraphId);
    const dcRes = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphDecisionClassEntity, 'DecisionClass' | 'Mode'>>(
        {
            EntityName: GRAPH_DECISION_CLASSES_ENTITY,
            Fields: ['DecisionClass', 'Mode'],
            ExtraFilter: `[GraphID] = '${safeGraphId}' AND [DecisionClass] = '${EscapeSQLString(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!dcRes.Success) {
        const msg = `Failed reading '${GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS}' for graph '${trimmedGraphId}': ${dcRes.ErrorMessage}`;
        LogError(`ResolveGraphExternalAudiencePolicy: ${msg}`);
        throw new Error(msg);
    }
    const row = dcRes.Results?.[0];
    if (!row) {
        return {
            ExternalAudienceGraph: true,
            AllowAutoApprovalForExternalAudience: false,
            ExplicitExternalAudienceGraph: false,
        };
    }
    const optIn = row.Mode === 'Auto' || row.Mode === 'Auto With Audit';
    return {
        ExternalAudienceGraph: true,
        AllowAutoApprovalForExternalAudience: optIn,
        ExplicitExternalAudienceGraph: !optIn,
    };
}

interface LoadedConceptInfo {
    readonly graphId: string;
    readonly conceptTypeId: string | null;
    readonly conceptTypeName: string | null;
    readonly authorityTierId: string | null;
    readonly status: MJGraphConceptEntity['Status'];
}

async function loadConceptInfoOrThrow(
    conceptId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<LoadedConceptInfo> {
    if (typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(CONCEPTS_ENTITY)) {
        throw new Error(`Cannot load target concept '${conceptId}': '${CONCEPTS_ENTITY}' entity metadata or provider.GetEntityObject is unavailable.`);
    }
    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPTS_ENTITY, readUser);
    const loaded = await concept.InnerLoad(CompositeKey.FromID(conceptId)); // first-pk-ok: MJ: Graph Concepts single PK ID
    if (!loaded || !concept.GraphID) {
        const msg = `Authoritative Canon read failed: target concept '${conceptId}' could not be loaded or has no GraphID.`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    return {
        graphId: concept.GraphID,
        conceptTypeId: concept.ConceptTypeID ?? null,
        conceptTypeName: concept.ConceptType?.trim() || null,
        authorityTierId: concept.AuthorityTierID ?? null,
        status: concept.Status,
    };
}

interface LoadedEdgeInfo {
    readonly graphId: string;
    readonly edgeTypeName: string | null;
    readonly status: MJGraphEdgeEntity['Status'];
    readonly touchesApprovedConcept: boolean;
}

async function loadEdgeInfoOrThrow(
    edgeId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<LoadedEdgeInfo> {
    if (typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(EDGES_ENTITY)) {
        throw new Error(`Cannot load target edge '${edgeId}': '${EDGES_ENTITY}' entity metadata or provider.GetEntityObject is unavailable.`);
    }
    const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGES_ENTITY, readUser);
    const loaded = await edge.InnerLoad(CompositeKey.FromID(edgeId)); // first-pk-ok: MJ: Graph Edges single PK ID
    if (!loaded || !edge.GraphID) {
        const msg = `Authoritative Canon read failed: target edge '${edgeId}' could not be loaded or has no GraphID.`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }

    let edgeTypeName = edge.EdgeType?.trim() || null;
    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    const conceptEndpointIds: string[] = [];
    if (edge.SourceRecordID?.trim() && (!conceptsEntityId || UUIDsEqual(edge.SourceEntityID, conceptsEntityId))) {
        conceptEndpointIds.push(edge.SourceRecordID.trim());
    }
    if (edge.TargetRecordID?.trim() && (!conceptsEntityId || UUIDsEqual(edge.TargetEntityID, conceptsEntityId))) {
        conceptEndpointIds.push(edge.TargetRecordID.trim());
    }

    let touchesApprovedConcept = false;
    if (canRunView(provider)) {
        const rv = RunView.FromMetadataProvider(provider);
        const queries: RunViewParams[] = [];
        const queryKeys: Array<'edgeType' | 'approvedEndpoints'> = [];
        if (!edgeTypeName && edge.EdgeTypeID?.trim() && provider.EntityByName?.(EDGE_TYPES_ENTITY)) {
            queryKeys.push('edgeType');
            queries.push({
                EntityName: EDGE_TYPES_ENTITY,
                Fields: ['ID', 'Name'],
                ExtraFilter: `[ID] = '${EscapeSQLString(edge.EdgeTypeID.trim())}'`,
                MaxRows: 1,
                ResultType: 'simple',
            });
        }
        if (conceptEndpointIds.length > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
            const inList = conceptEndpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            queryKeys.push('approvedEndpoints');
            queries.push({
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                ResultType: 'count_only',
                BypassCache: true,
            });
        }
        if (queries.length > 0) {
            const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
            const results = hasBatch
                ? await rv.RunViews<Record<string, unknown>>(queries, readUser)
                : await Promise.all(queries.map((q) => rv.RunView<Record<string, unknown>>(q, readUser)));
            for (let i = 0; i < queryKeys.length; i++) {
                const res = results[i];
                if (!res?.Success) {
                    const msg = `Failed reading '${queryKeys[i]}' for edge '${edgeId}': ${res?.ErrorMessage ?? 'unknown error'}`;
                    LogError(`CanonProposalScoringInputsResolver: ${msg}`);
                    throw new Error(msg);
                }
                if (queryKeys[i] === 'edgeType') {
                    const row = res.Results?.[0] as Pick<MJGraphEdgeTypeEntity, 'Name'> | undefined;
                    edgeTypeName = row?.Name?.trim() || null;
                } else {
                    touchesApprovedConcept = (res.TotalRowCount ?? 0) > 0;
                }
            }
        }
    }

    return {
        graphId: edge.GraphID,
        edgeTypeName,
        status: edge.Status,
        touchesApprovedConcept,
    };
}

async function resolveConceptTypeNameOrThrow(
    conceptTypeId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (!conceptTypeId || !canRunView(provider) || !provider.EntityByName?.(CONCEPT_TYPES_ENTITY)) {
        return null;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptTypeEntity, 'ID' | 'Name'>>(
        {
            EntityName: CONCEPT_TYPES_ENTITY,
            Fields: ['ID', 'Name'],
            ExtraFilter: `[ID] = '${EscapeSQLString(conceptTypeId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        readUser,
    );
    if (!res.Success) {
        const msg = `Failed resolving concept type '${conceptTypeId}': ${res.ErrorMessage}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    return res.Results?.[0]?.Name?.trim() || null;
}

async function resolveAuthorityTierOrThrow(
    authorityTierId: string | null,
    authorityTierName: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Name: string | null; readonly Rank: number | null }> {
    if ((!authorityTierId && !authorityTierName) || !canRunView(provider) || !provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        return { Name: authorityTierName, Rank: null };
    }
    const filter = authorityTierId
        ? `[ID] = '${EscapeSQLString(authorityTierId)}'`
        : `[Name] = '${EscapeSQLString(authorityTierName!)}'`;
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Rank'>>(
        {
            EntityName: AUTHORITY_TIERS_ENTITY,
            Fields: ['ID', 'Name', 'Rank'],
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'simple',
        },
        readUser,
    );
    if (!res.Success) {
        const msg = `Failed resolving authority tier '${authorityTierId ?? authorityTierName}': ${res.ErrorMessage}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    const row = res.Results?.[0];
    return {
        Name: row?.Name?.trim() || authorityTierName || null,
        Rank: typeof row?.Rank === 'number' && Number.isFinite(row.Rank) ? row.Rank : null,
    };
}

/**
 * Counts downstream dependent structural edges via `ResultType: 'count_only'` (excluding provenance,
 * conflict/lifecycle edges, and the concept's own outgoing `DependsOn` edges — Findings 630 & 653)
 * and checks whether any active `Contradicts` OR `Supersedes` edge connects `conceptId` to an
 * `Approved` concept (Findings 625, 627, 635, 652).
 */
async function resolveConceptEdgeFactsOrThrow(
    conceptId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly DependentCount: number;
    readonly ContradictsApproved: boolean;
    readonly SupersedesApproved: boolean;
}> {
    if (!canRunView(provider) || !provider.EntityByName?.(EDGES_ENTITY)) {
        return { DependentCount: 0, ContradictsApproved: false, SupersedesApproved: false };
    }
    const safeId = EscapeSQLString(conceptId);
    const excludedList = NON_DEPENDENT_EDGE_TYPES.map((t) => `'${t}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const depParams: RunViewParams = {
        EntityName: EDGES_ENTITY,
        ExtraFilter:
            `(([TargetRecordID] = '${safeId}' AND [EdgeType] NOT IN (${excludedList})) ` +
            `OR ([SourceRecordID] = '${safeId}' AND [EdgeType] NOT IN (${excludedList}, 'DependsOn'))) ` +
            `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
        ResultType: 'count_only',
        BypassCache: true,
    };
    const conflictParams: RunViewParams = {
        EntityName: EDGES_ENTITY,
        Fields: ['EdgeType', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
        ExtraFilter:
            `([SourceRecordID] = '${safeId}' OR [TargetRecordID] = '${safeId}') ` +
            `AND [EdgeType] IN ('Contradicts', 'Supersedes') ` +
            `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
        IgnoreMaxRows: true,
        ResultType: 'simple',
        BypassCache: true,
    };

    const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
    const [depRes, conflictRes] = hasBatch
        ? await rv.RunViews<Record<string, unknown>>([depParams, conflictParams], readUser)
        : await Promise.all([rv.RunView<Record<string, unknown>>(depParams, readUser), rv.RunView<Record<string, unknown>>(conflictParams, readUser)]);

    if (!depRes?.Success) {
        const msg = `Failed counting dependent edges for concept '${conceptId}': ${depRes?.ErrorMessage ?? 'unknown error'}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    if (!conflictRes?.Success) {
        const msg = `Failed reading Contradicts/Supersedes edges for concept '${conceptId}': ${conflictRes?.ErrorMessage ?? 'unknown error'}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }

    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    const contradictsIds = new UUIDSet();
    const supersedesIds = new UUIDSet();
    const allCounterpartIds = new UUIDSet();
    for (const row of (conflictRes.Results ?? []) as Array<
        Pick<MJGraphEdgeEntity, 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>
    >) {
        const otherIsTarget = UUIDsEqual(row.SourceRecordID, conceptId);
        const otherEntityId = otherIsTarget ? row.TargetEntityID : row.SourceEntityID;
        const otherRecordId = otherIsTarget ? row.TargetRecordID : row.SourceRecordID;
        if (!otherRecordId?.trim() || (conceptsEntityId && !UUIDsEqual(otherEntityId, conceptsEntityId))) {
            continue;
        }
        const trimmedOther = otherRecordId.trim();
        allCounterpartIds.Add(trimmedOther);
        const typeLower = row.EdgeType?.trim().toLowerCase() ?? '';
        if (typeLower === SUPERSEDES_EDGE_TYPE_LOWER) {
            supersedesIds.Add(trimmedOther);
        } else {
            contradictsIds.Add(trimmedOther);
        }
    }

    let contradictsApproved = false;
    let supersedesApproved = false;
    if (allCounterpartIds.Size > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
        const inList = Array.from(allCounterpartIds)
            .map((id) => `'${EscapeSQLString(id)}'`)
            .join(', ');
        const appRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!appRes.Success) {
            const msg = `Failed verifying approved counterparts of Contradicts/Supersedes edges for concept '${conceptId}': ${appRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        for (const row of appRes.Results ?? []) {
            if (row.ID && contradictsIds.Has(row.ID)) {
                contradictsApproved = true;
            }
            if (row.ID && supersedesIds.Has(row.ID)) {
                supersedesApproved = true;
            }
        }
    }

    return {
        DependentCount: depRes.TotalRowCount ?? 0,
        ContradictsApproved: contradictsApproved,
        SupersedesApproved: supersedesApproved,
    };
}

/**
 * Resolves ALL authoritative DB facts for a proposal (shared across Slice 5.1 scorer,
 * Slice 5.3 router, Proposal Ledger, and `MJGraphConceptEntityServer`/`MJGraphEdgeEntityServer` —
 * Findings 587, 591, 624, 625, 627, 630, 631, 634-638, 652-654).
 */
export async function ResolveAuthoritativeProposalFacts(
    params: ResolveProposalScoringInputParams,
    provider: IMetadataProvider,
): Promise<AuthoritativeProposalFacts> {
    const appliedConceptId = params.AppliedGraphConceptID?.trim() || null;
    const appliedEdgeId = params.AppliedGraphEdgeID?.trim() || null;

    if (PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET.has(params.ProposalType) && !appliedConceptId) {
        throw new Error(
            `Proposal type '${params.ProposalType}' requires relational AppliedGraphConceptID; payload-only conceptId targets are refused (Finding 624).`,
        );
    }

    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const payload = parsePayloadObject(params.ProposedPayload);

    const [conceptInfo, edgeInfo, sourceFacts] = await Promise.all([
        appliedConceptId ? loadConceptInfoOrThrow(appliedConceptId, readUser, provider) : Promise.resolve(null),
        appliedEdgeId ? loadEdgeInfoOrThrow(appliedEdgeId, readUser, provider) : Promise.resolve(null),
        ResolveProposalSourceFactsOrThrow(
            {
                ProposalID: params.ProposalID,
                AppliedGraphConceptID: appliedConceptId,
                AppliedGraphEdgeID: appliedEdgeId,
                PendingSources: params.PendingSources,
            },
            readUser,
            provider,
        ),
    ]);

    if (conceptInfo && edgeInfo && !UUIDsEqual(conceptInfo.graphId, edgeInfo.graphId)) {
        throw new Error(
            `Target concept graph '${conceptInfo.graphId}' conflicts with target edge graph '${edgeInfo.graphId}'.`,
        );
    }
    const authoritativeGraphId = conceptInfo?.graphId ?? edgeInfo?.graphId ?? params.GraphID?.trim() ?? null;
    if (params.GraphID?.trim() && authoritativeGraphId && !UUIDsEqual(params.GraphID.trim(), authoritativeGraphId)) {
        throw new Error(
            `Caller GraphID '${params.GraphID.trim()}' does not match target record's authoritative graph '${authoritativeGraphId}'.`,
        );
    }

    // Finding 638: NEVER read authorityTierId from caller ProposedPayload; derive strictly from
    // stored target concept or stored Content Source configuration!
    const effectiveConceptTypeId = conceptInfo?.conceptTypeId ?? readStringField(payload, ['conceptTypeId', 'conceptTypeID']);
    const effectiveAuthorityTierId = conceptInfo?.authorityTierId ?? sourceFacts.SourceAuthorityTierID;
    const effectiveAuthorityTierName = effectiveAuthorityTierId ? null : sourceFacts.SourceAuthorityTierName;

    const [conceptTypeName, authorityTier, conceptEdgeFacts, externalPolicy] = await Promise.all([
        conceptInfo?.conceptTypeName
            ? Promise.resolve(conceptInfo.conceptTypeName)
            : resolveConceptTypeNameOrThrow(effectiveConceptTypeId, readUser, provider),
        resolveAuthorityTierOrThrow(effectiveAuthorityTierId, effectiveAuthorityTierName, readUser, provider),
        appliedConceptId
            ? resolveConceptEdgeFactsOrThrow(appliedConceptId, readUser, provider)
            : Promise.resolve({ DependentCount: 0, ContradictsApproved: false, SupersedesApproved: false }),
        ResolveGraphExternalAudiencePolicy(authoritativeGraphId, readUser, provider),
    ]);

    const edgeTypeLower = edgeInfo?.edgeTypeName?.toLowerCase() ?? '';
    const contradictsApproved =
        params.ProposalType === 'Resolve Graph Contradiction' ||
        conceptEdgeFacts.ContradictsApproved ||
        (edgeTypeLower === CONTRADICTS_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    const supersedesApproved =
        (SUPERSEDING_PROPOSAL_TYPES.has(params.ProposalType) && conceptInfo?.status === 'Approved') ||
        conceptEdgeFacts.SupersedesApproved ||
        (edgeTypeLower === SUPERSEDES_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    const resolvedSourceKind =
        sourceFacts.ExplicitSourceKind ??
        DeriveDefaultSourceKindFromAuthorityTier(
            authorityTier.Name,
            authorityTier.Rank,
            sourceFacts.HasDocumentSource,
            sourceFacts.HasEmployeeStatementSource,
        );

    return {
        GraphID: authoritativeGraphId,
        ConceptTypeName: conceptTypeName,
        AuthorityTierName: authorityTier.Name,
        AuthorityTierRank: authorityTier.Rank,
        TargetConceptStatus: conceptInfo?.status ?? null,
        TargetEdgeTypeName: edgeInfo?.edgeTypeName ?? null,
        TargetEdgeStatus: edgeInfo?.status ?? null,
        TargetEdgeTouchesApprovedConcept: edgeInfo?.touchesApprovedConcept === true,
        DependentCount: conceptEdgeFacts.DependentCount,
        ContradictsApproved: contradictsApproved,
        SupersedesApproved: supersedesApproved,
        ExternalAudienceGraph: externalPolicy.ExternalAudienceGraph,
        AllowAutoApprovalForExternalAudience: externalPolicy.AllowAutoApprovalForExternalAudience,
        ExplicitExternalAudienceGraph: externalPolicy.ExplicitExternalAudienceGraph,
        SourceKind: resolvedSourceKind,
        SourceApproverUserID: sourceFacts.SourceApproverUserID,
        SourceApproverRoleID: sourceFacts.SourceApproverRoleID,
        HasDocumentSource: sourceFacts.HasDocumentSource,
        DerivedSourceTrustCeiling: sourceFacts.DerivedSourceTrustCeiling,
        DerivedDistinctUserCount: sourceFacts.DerivedDistinctUserCount,
        EvidenceSourceCount: sourceFacts.EvidenceSourceCount,
        SourcesVerifiedFromDb: sourceFacts.SourcesVerifiedFromDb,
    };
}

/**
 * Builds the deterministic D29 {@link ProposalScoringInput} from {@link ResolveAuthoritativeProposalFacts},
 * recording honest per-field `SignalProvenance` (`'Read'` iff derived from stored DB rows/locked columns;
 * `'Asserted'` for caller/extractor hints — Findings 625 & 638).
 */
export async function ResolveCanonProposalScoringInput(
    params: ResolveProposalScoringInputParams,
    _contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ScoringInput: ProposalScoringInput; readonly Facts: AuthoritativeProposalFacts }> {
    const facts = await ResolveAuthoritativeProposalFacts(params, provider);
    const payload = parsePayloadObject(params.ProposedPayload);
    const signals = params.ScoringSignals ?? null;

    const extractionConfidence =
        signals?.ExtractionConfidence ?? readNumericField(payload, ['confidence', 'extractionConfidence']);
    const crossModelFromStored = params.StoredCrossModelAgreementCount != null;
    const outlierFromStored = params.StoredIsSingleModelOutlier != null;

    const signalProvenance: ProposalConfidenceSignalProvenanceMap = {
        ClassHistoricalAgreementRate: 'Asserted',
        CrossModelAgreementCount: crossModelFromStored ? 'Read' : 'Asserted',
        DistinctUserCount: facts.SourcesVerifiedFromDb ? 'Read' : 'Asserted',
        EvidenceSourceCount: facts.SourcesVerifiedFromDb ? 'Read' : 'Asserted',
        ExtractionConfidence: 'Asserted',
        IsSingleModelOutlier: outlierFromStored ? 'Read' : 'Asserted',
        ReplayWinDelta: 'Read',
        SourceAuthorityTierRank: 'Read',
        SourceTrustCeiling: facts.SourcesVerifiedFromDb ? 'Read' : 'Asserted',
    };

    return {
        Facts: facts,
        ScoringInput: {
            ProposalType: params.ProposalType,
            ConceptTypeName: facts.ConceptTypeName,
            DependentCount: facts.DependentCount,
            ContradictsApproved: facts.ContradictsApproved,
            SupersedesApproved: facts.SupersedesApproved,
            ExternalAudienceGraph: facts.ExplicitExternalAudienceGraph,
            SourceTrustCeiling: facts.DerivedSourceTrustCeiling,
            SourceAuthorityTierRank: facts.AuthorityTierRank,
            DistinctUserCount: facts.DerivedDistinctUserCount,
            CrossModelAgreementCount: params.StoredCrossModelAgreementCount ?? signals?.CrossModelAgreementCount ?? 1,
            IsSingleModelOutlier: params.StoredIsSingleModelOutlier ?? signals?.IsSingleModelOutlier === true,
            ExtractionConfidence: extractionConfidence,
            EvidenceSourceCount: facts.EvidenceSourceCount,
            ReplayWinDelta: params.ReplayWinDelta ?? null,
            ClassHistoricalAgreementRate: signals?.ClassHistoricalAgreementRate ?? null,
            SignalProvenance: signalProvenance,
        },
    };
}
