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
import { EscapeSQLString, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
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
import {
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
} from './CanonProposalOverrule';
import { GetActiveCanonExtractionReadMemo, GetExtractionMemoProviderPrefix, IsInSourceRetractionReviewScope } from './canonProposalInternalScopes';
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
    /** Optional proposal type; server-only `'Ratify Provisional Item'` bypasses D61 Draft holding (D28). */
    readonly ProposalType?: string | null;
    /** Optional proposal sampler strategy; `'Taxonomy Import'` is a steward-initiated import eligible for human approval (D48 / MJ#6811). */
    readonly SamplerStrategy?: string | null;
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
    /** Optional sampler strategy (`'Taxonomy Import'`, `'Provisional Expiry'`, etc.); persisted value takes precedence when ProposalID is present. */
    readonly SamplerStrategy?: string | null;
    /** Optional upper-bound ceiling; authoritative trust is NEVER elevated above stored source rows (Finding 634) and imports may clamp downward (C2). */
    readonly SourceTrustCeiling?: CanonScorerSourceTrustCeiling | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ProposedPayload?: Record<string, unknown> | string | null;
    /** Unsaved sources being attached in the same `RecordCanonProposal` transaction. */
    readonly PendingSources?: readonly PendingProposalSourceRef[] | null;
    /** Optional proposer user or ID used to verify proposer readability of cited sources (Finding 657/658). */
    readonly ProposerUser?: UserInfo | null;
    readonly ProposerUserID?: string | null;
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
    readonly SourceAuthorityTierID: string | null;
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
    /** Server-derived trust tier per `PendingSources` index for `TrustTierAtSnapshot` stamping (Finding 657). */
    readonly DerivedTrustTierByPendingIndex: ReadonlyMap<number, CanonScorerSourceTrustCeiling>;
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
 * True when a `'Taxonomy Import'` proposal lacks external D61 backing (at least one document source
 * or `MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS` corroborating human authors). Under Q4, unbacked
 * taxonomy imports remain eligible for human review offering (`EligibleForApprovalOffering = true`)
 * rather than stalling in `Draft`, still require a person to approve, and are capped at `'Provisional'`.
 */
export function IsUnbackedTaxonomyImport(input: {
    readonly SamplerStrategy?: string | null;
    readonly HasDocumentSource?: boolean | null;
    readonly DistinctUserCount?: number | null;
}): boolean {
    if (input.SamplerStrategy !== TAXONOMY_IMPORT_SAMPLER_STRATEGY) {
        return false;
    }
    const hasDoc = input.HasDocumentSource === true;
    const distinctUsers =
        input.DistinctUserCount != null && Number.isFinite(input.DistinctUserCount)
            ? Math.max(0, Math.floor(input.DistinctUserCount))
            : 0;
    return !hasDoc && distinctUsers < MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS;
}

/**
 * True when evaluating a server-authored `'Ratify Provisional Item'` / `'Provisional Expiry'`
 * proposal (clients are forbidden from creating or mutating either field by entity-server guards).
 */
export function IsServerProvisionalExpiryRatification(input: {
    readonly ProposalType?: string | null;
    readonly SamplerStrategy?: string | null;
}): boolean {
    return (
        input.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE &&
        input.SamplerStrategy === PROVISIONAL_EXPIRY_SAMPLER_STRATEGY
    );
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
    // C1 / D28: Server-authored Provisional Expiry ratification proposals operate on existing
    // Provisional concepts/edges (including unbacked Q4 Taxonomy Imports) and must reach stewards
    // in Awaiting Approval so they can ratify, extend, or retire the item rather than stalling in Draft.
    if (IsServerProvisionalExpiryRatification(input)) {
        return {
            Eligible: true,
            RequiredBacking: 'None',
            Reason: 'Server-authored Provisional Expiry ratification proposals require human steward review (D28).',
        };
    }
    // ADV-13 + Q4: Only lift the EmployeeStatement backing requirement for source-less server-authored
    // Taxonomy Import proposals (guarded on create/update by GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION);
    // never override OrganizingPolicy (Named Owner) or ProcessDocumentation (Provisional) routes.
    if (IsUnbackedTaxonomyImport(input)) {
        return {
            Eligible: true,
            RequiredBacking: 'None',
            Reason: 'Taxonomy Import proposals without document or cross-user backing are offered for human review under the D61 exception and capped at Provisional (D48 / D61 / Q4).',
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
    readonly ProposalType?: string | null;
    readonly SamplerStrategy?: string | null;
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
    if (IsServerProvisionalExpiryRatification(input)) {
        return {
            EligibleForApprovalOffering: true,
            DefaultPromotionRoute: 'Human',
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
    if (IsUnbackedTaxonomyImport(input)) {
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
 * Maps a source's `MJ: Graph Authority Tiers` name/rank to the default D61 {@link CanonSourceKind}
 * when no explicit `GraphOverlay.SourceKind` is configured on a linked Content Source (Findings 591 & 658).
 *
 * Fail-closed rule (Finding 658): when a proposal has zero readable source rows (`hasAnySource === false`),
 * it NEVER defaults to permissive `'GeneralReference'` — it resolves to `'EmployeeStatement'` so D61 holds it in Draft.
 */
export function DeriveDefaultSourceKindFromAuthorityTier(
    tierName: string | null | undefined,
    tierRank: number | null | undefined,
    hasDocumentSource: boolean,
    hasEmployeeStatementSource = false,
    hasAnySource = true,
): CanonSourceKind {
    if (!hasAnySource && !hasDocumentSource) {
        return 'EmployeeStatement';
    }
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
            SkipTotalRowCount: true,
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
    // Finding 1256: never memoize mutable concept Status across a long extraction run so concurrent
    // approval or deprecation is reflected immediately in scoring & TrustTierAtSnapshot.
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
                SkipTotalRowCount: true,
                ResultType: 'simple',
            });
        }
        if (conceptEndpointIds.length > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
            const inList = conceptEndpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            queryKeys.push('approvedEndpoints');
            queries.push({
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'Status'],
                ExtraFilter: `[ID] IN (${inList})`,
                MaxRows: conceptEndpointIds.length,
                SkipTotalRowCount: true,
                ResultType: 'simple',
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
                    for (const rawRow of res.Results ?? []) {
                        const row = rawRow as Pick<MJGraphConceptEntity, 'ID' | 'Status'>;
                        if (row.Status === 'Approved') {
                            touchesApprovedConcept = true;
                        }
                    }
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

interface Stage2BatchResult {
    readonly ConceptTypeName: string | null;
    readonly ConceptAuthorityTier: { readonly Name: string | null; readonly Rank: number | null };
    readonly SourceAuthorityTier: { readonly ID: string | null; readonly Name: string | null; readonly Rank: number | null };
    readonly DependentCount: number;
    readonly ConflictRows: readonly Pick<
        MJGraphEdgeEntity,
        'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'
    >[];
    readonly ExternalPolicy: GraphExternalAudiencePolicy;
}

const MAX_CONCEPT_ID_CHUNK_SIZE = 500; // Bounds known-ID IN(...) queries on MJ: Graph Concepts (Finding 674)

function buildStage2Specs(params: {
    readonly effectiveConceptTypeId: string | null;
    readonly conceptTypeAlreadyKnown: boolean;
    readonly conceptAuthorityTierId: string | null;
    readonly sourceAuthorityTierId: string | null;
    readonly sourceAuthorityTierName: string | null;
    readonly appliedConceptId: string | null;
    readonly graphId: string | null;
    readonly provider: IMetadataProvider;
}): Array<{ readonly key: string; readonly params: RunViewParams }> {
    const { provider } = params;
    const specs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    if (!params.conceptTypeAlreadyKnown && params.effectiveConceptTypeId && provider.EntityByName?.(CONCEPT_TYPES_ENTITY)) {
        specs.push({
            key: 'conceptType',
            params: {
                EntityName: CONCEPT_TYPES_ENTITY,
                Fields: ['ID', 'Name'],
                ExtraFilter: `[ID] = '${EscapeSQLString(params.effectiveConceptTypeId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        });
    }
    if (params.conceptAuthorityTierId && provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        specs.push({
            key: 'conceptAuthorityTier',
            params: {
                EntityName: AUTHORITY_TIERS_ENTITY,
                Fields: ['ID', 'Name', 'Rank'],
                ExtraFilter: `[ID] = '${EscapeSQLString(params.conceptAuthorityTierId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        });
    }
    if (params.sourceAuthorityTierId && IsValidUUID(params.sourceAuthorityTierId) && provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        specs.push({
            key: 'sourceAuthorityTier',
            params: {
                EntityName: AUTHORITY_TIERS_ENTITY,
                Fields: ['ID', 'Name', 'Rank', 'Status'],
                ExtraFilter: `[ID] = '${EscapeSQLString(params.sourceAuthorityTierId)}' AND [Status] = 'Active'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        });
    } else if (!params.sourceAuthorityTierId && params.sourceAuthorityTierName && provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        specs.push({
            key: 'sourceAuthorityTier',
            params: {
                EntityName: AUTHORITY_TIERS_ENTITY,
                Fields: ['ID', 'Name', 'Rank', 'Status'],
                ExtraFilter: `[Name] = '${EscapeSQLString(params.sourceAuthorityTierName)}' AND [Status] = 'Active'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        });
    }
    if (params.appliedConceptId && provider.EntityByName?.(EDGES_ENTITY)) {
        // Findings 653, 659, 673, 1236 & 1245: PostgreSQL uses LOWER() for case-insensitive UUID match
        // on varchar SourceRecordID/TargetRecordID. On SQL Server, match both uppercase and lowercase
        // canonical forms via IN (...) so SQL Server can seek IDX_AUTO_MJ_FKEY_GraphEdge_* even under
        // case-sensitive collations without LOWER() defeating the index.
        const isSqlServer = (provider as { PlatformKey?: string }).PlatformKey === 'sqlserver';
        const lowerId = params.appliedConceptId.toLowerCase();
        const upperId = params.appliedConceptId.toUpperCase();
        const sqlServerMatcher = (col: string): string =>
            lowerId === upperId
                ? `[${col}] = '${EscapeSQLString(lowerId)}'`
                : `[${col}] IN ('${EscapeSQLString(upperId)}', '${EscapeSQLString(lowerId)}')`;
        const srcExpr = isSqlServer ? sqlServerMatcher('SourceRecordID') : `LOWER([SourceRecordID]) = '${EscapeSQLString(lowerId)}'`;
        const tgtExpr = isSqlServer ? sqlServerMatcher('TargetRecordID') : `LOWER([TargetRecordID]) = '${EscapeSQLString(lowerId)}'`;
        const excludedList = NON_DEPENDENT_EDGE_TYPES.map((t) => `'${t}'`).join(', ');
        specs.push({
            key: 'depCount',
            params: {
                EntityName: EDGES_ENTITY,
                ExtraFilter:
                    `((${tgtExpr} AND [EdgeType] NOT IN (${excludedList})) ` +
                    `OR (${srcExpr} AND [EdgeType] NOT IN (${excludedList}, 'DependsOn', 'PartOf', 'IsA'))) ` +
                    `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
                ResultType: 'count_only',
                BypassCache: true,
            },
        });
        specs.push({
            key: 'conflictEdges',
            params: {
                EntityName: EDGES_ENTITY,
                Fields: ['EdgeType', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
                ExtraFilter:
                    `(${srcExpr} OR ${tgtExpr}) ` +
                    `AND [EdgeType] IN ('Contradicts', 'Supersedes') ` +
                    `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (params.graphId && provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY)) {
        specs.push({
            key: 'externalAudience',
            params: {
                EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                Fields: ['DecisionClass', 'Mode'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(params.graphId)}' AND [DecisionClass] = '${EscapeSQLString(GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    return specs;
}

/** Executes all stage-2 metadata/edge/decision-class lookups in ONE batched `RunViews` call (Findings 670, 1242 & 1243). */
async function resolveStage2FactsInOneBatchOrThrow(
    params: {
        readonly effectiveConceptTypeId: string | null;
        readonly knownConceptTypeName: string | null;
        readonly conceptAuthorityTierId: string | null;
        readonly sourceAuthorityTierId: string | null;
        readonly sourceAuthorityTierName: string | null;
        readonly appliedConceptId: string | null;
        readonly graphId: string | null;
    },
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Stage2BatchResult> {
    const defaultExternal: GraphExternalAudiencePolicy = {
        ExternalAudienceGraph: true,
        AllowAutoApprovalForExternalAudience: false,
        ExplicitExternalAudienceGraph: false,
    };
    if (!canRunView(provider)) {
        return {
            ConceptTypeName: params.knownConceptTypeName,
            ConceptAuthorityTier: { Name: null, Rank: null },
            SourceAuthorityTier: { ID: null, Name: null, Rank: null },
            DependentCount: 0,
            ConflictRows: [],
            ExternalPolicy: defaultExternal,
        };
    }

    // Finding 1243: ALWAYS read ConceptTypes and AuthorityTiers through the caller's provider
    // (never global GraphEngine.Instance), optionally memoizing per-provider results within the
    // short-lived AsyncLocalStorage extraction read memo (Finding 1242).
    const extractionMemo = GetActiveCanonExtractionReadMemo();
    const providerPrefix = extractionMemo ? GetExtractionMemoProviderPrefix(provider) : '';
    const memoGraphKey = extractionMemo && params.graphId?.trim() ? `${providerPrefix}${NormalizeUUID(params.graphId.trim())}` : null;
    const cachedExternalPolicy = memoGraphKey ? (extractionMemo?.ExternalAudienceByGraphId.get(memoGraphKey) ?? null) : null;

    const conceptTypeKey =
        extractionMemo && params.effectiveConceptTypeId?.trim()
            ? `${providerPrefix}ct:${NormalizeUUID(params.effectiveConceptTypeId.trim())}`
            : null;
    const conceptTierKey =
        extractionMemo && params.conceptAuthorityTierId?.trim()
            ? `${providerPrefix}concept-at-id:${NormalizeUUID(params.conceptAuthorityTierId.trim())}`
            : null;
    const validSourceTierId =
        params.sourceAuthorityTierId?.trim() && IsValidUUID(params.sourceAuthorityTierId.trim())
            ? params.sourceAuthorityTierId.trim()
            : null;
    const sourceTierKey = extractionMemo
        ? validSourceTierId
            ? `${providerPrefix}source-at-id:${NormalizeUUID(validSourceTierId)}`
            : params.sourceAuthorityTierName?.trim()
              ? `${providerPrefix}source-at-name:${params.sourceAuthorityTierName.trim().toLowerCase()}`
              : null
        : null;

    const cachedConceptTypeName =
        params.knownConceptTypeName ?? (conceptTypeKey ? (extractionMemo?.ConceptTypeNameByProviderKey.get(conceptTypeKey) ?? null) : null);
    const cachedConceptTier = conceptTierKey ? (extractionMemo?.AuthorityTierByProviderKey.get(conceptTierKey) ?? null) : null;
    const cachedSourceTier = sourceTierKey ? (extractionMemo?.AuthorityTierByProviderKey.get(sourceTierKey) ?? null) : null;

    const specs = buildStage2Specs({
        effectiveConceptTypeId: cachedConceptTypeName ? null : params.effectiveConceptTypeId,
        conceptTypeAlreadyKnown: Boolean(cachedConceptTypeName),
        conceptAuthorityTierId: cachedConceptTier ? null : params.conceptAuthorityTierId,
        sourceAuthorityTierId: cachedSourceTier ? null : validSourceTierId,
        sourceAuthorityTierName: cachedSourceTier ? null : (validSourceTierId ? null : params.sourceAuthorityTierName),
        appliedConceptId: params.appliedConceptId,
        graphId: cachedExternalPolicy ? null : params.graphId,
        provider,
    });
    const rv = RunView.FromMetadataProvider(provider);
    const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
    const results =
        specs.length === 0
            ? []
            : hasBatch
              ? await rv.RunViews<Record<string, unknown>>(specs.map((s) => s.params), readUser)
              : await Promise.all(specs.map((s) => rv.RunView<Record<string, unknown>>(s.params, readUser)));

    const byKey = new Map<string, { readonly Results: readonly Record<string, unknown>[]; readonly TotalRowCount: number }>();
    for (let i = 0; i < specs.length; i++) {
        const res = results[i];
        if (!res?.Success) {
            const msg = `Failed stage-2 read '${specs[i].key}' (${specs[i].params.EntityName}): ${res?.ErrorMessage ?? 'unknown error'}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        byKey.set(specs[i].key, { Results: res.Results ?? [], TotalRowCount: res.TotalRowCount ?? 0 });
    }

    const ctRow = byKey.get('conceptType')?.Results[0] as Pick<MJGraphConceptTypeEntity, 'Name'> | undefined;
    const catRow = byKey.get('conceptAuthorityTier')?.Results[0] as Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Rank'> | undefined;
    const rawSatRow = byKey.get('sourceAuthorityTier')?.Results[0] as Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Rank' | 'Status'> | undefined;
    const satRow = rawSatRow && (rawSatRow.Status == null || rawSatRow.Status === 'Active') ? rawSatRow : undefined;
    const extRow = byKey.get('externalAudience')?.Results[0] as Pick<MJGraphDecisionClassEntity, 'Mode'> | undefined;
    const extPolicy: GraphExternalAudiencePolicy =
        cachedExternalPolicy ??
        (extRow
            ? {
                  ExternalAudienceGraph: true,
                  AllowAutoApprovalForExternalAudience: extRow.Mode === 'Auto' || extRow.Mode === 'Auto With Audit',
                  ExplicitExternalAudienceGraph: !(extRow.Mode === 'Auto' || extRow.Mode === 'Auto With Audit'),
              }
            : defaultExternal);
    if (extractionMemo) {
        if (!cachedExternalPolicy && memoGraphKey) {
            extractionMemo.ExternalAudienceByGraphId.set(memoGraphKey, extPolicy);
        }
        if (!cachedConceptTypeName && conceptTypeKey && ctRow?.Name?.trim()) {
            extractionMemo.ConceptTypeNameByProviderKey.set(conceptTypeKey, ctRow.Name.trim());
        }
        if (!cachedConceptTier && conceptTierKey && catRow?.Name?.trim()) {
            extractionMemo.AuthorityTierByProviderKey.set(conceptTierKey, {
                ID: catRow.ID?.trim() || null,
                Name: catRow.Name.trim(),
                Rank: typeof catRow.Rank === 'number' && Number.isFinite(catRow.Rank) ? catRow.Rank : null,
            });
        }
        if (!cachedSourceTier && sourceTierKey && satRow?.Name?.trim()) {
            extractionMemo.AuthorityTierByProviderKey.set(sourceTierKey, {
                ID: satRow.ID?.trim() || null,
                Name: satRow.Name.trim(),
                Rank: typeof satRow.Rank === 'number' && Number.isFinite(satRow.Rank) ? satRow.Rank : null,
            });
        }
    }

    return {
        ConceptTypeName: cachedConceptTypeName ?? ctRow?.Name?.trim() ?? null,
        ConceptAuthorityTier: cachedConceptTier ?? {
            Name: catRow?.Name?.trim() || null,
            Rank: typeof catRow?.Rank === 'number' && Number.isFinite(catRow.Rank) ? catRow.Rank : null,
        },
        SourceAuthorityTier: cachedSourceTier
            ? {
                  ID: cachedSourceTier.ID ?? null,
                  Name: cachedSourceTier.Name,
                  Rank: cachedSourceTier.Rank,
              }
            : {
                  ID: satRow?.ID?.trim() || null,
                  Name: satRow?.Name?.trim() || null,
                  Rank: satRow && typeof satRow.Rank === 'number' && Number.isFinite(satRow.Rank) ? satRow.Rank : null,
              },
        DependentCount: byKey.get('depCount')?.TotalRowCount ?? 0,
        ConflictRows: (byKey.get('conflictEdges')?.Results ?? []) as Array<
            Pick<MJGraphEdgeEntity, 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>
        >,
        ExternalPolicy: extPolicy,
    };
}

async function resolveApprovedConflictFlagsOrThrow(
    conceptId: string,
    conflictRows: readonly Pick<
        MJGraphEdgeEntity,
        'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'
    >[],
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ContradictsApproved: boolean; readonly SupersedesApproved: boolean }> {
    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    const contradictsIds = new UUIDSet();
    const supersedesIds = new UUIDSet();
    const allCounterpartIds = new UUIDSet();
    for (const row of conflictRows) {
        const otherIsTarget = UUIDsEqual(row.SourceRecordID, conceptId);
        const otherEntityId = otherIsTarget ? row.TargetEntityID : row.SourceEntityID;
        const otherRecordId = otherIsTarget ? row.TargetRecordID : row.SourceRecordID;
        if (!otherRecordId?.trim() || (conceptsEntityId && !UUIDsEqual(otherEntityId, conceptsEntityId))) {
            continue;
        }
        const trimmedOther = otherRecordId.trim();
        allCounterpartIds.Add(trimmedOther);
        if ((row.EdgeType?.trim().toLowerCase() ?? '') === SUPERSEDES_EDGE_TYPE_LOWER) {
            supersedesIds.Add(trimmedOther);
        } else {
            contradictsIds.Add(trimmedOther);
        }
    }
    if (allCounterpartIds.Size === 0 || !canRunView(provider) || !provider.EntityByName?.(CONCEPTS_ENTITY)) {
        return { ContradictsApproved: false, SupersedesApproved: false };
    }
    // Finding 674: strictly bounded MaxRows (chunked, NEVER IgnoreMaxRows) on MJ: Graph Concepts!
    const ids = Array.from(allCounterpartIds);
    const rv = RunView.FromMetadataProvider(provider);
    const chunkParams: RunViewParams[] = [];
    for (let i = 0; i < ids.length; i += MAX_CONCEPT_ID_CHUNK_SIZE) {
        const chunk = ids.slice(i, i + MAX_CONCEPT_ID_CHUNK_SIZE);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        chunkParams.push({
            EntityName: CONCEPTS_ENTITY,
            Fields: ['ID'],
            ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
            MaxRows: chunk.length,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        });
    }
    const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
    const appResults = hasBatch
        ? await rv.RunViews<Pick<MJGraphConceptEntity, 'ID'>>(chunkParams, readUser)
        : await Promise.all(chunkParams.map((p) => rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(p, readUser)));
    let contradictsApproved = false;
    let supersedesApproved = false;
    for (const appRes of appResults) {
        if (!appRes?.Success) {
            const msg = `Failed verifying approved counterparts of Contradicts/Supersedes edges for concept '${conceptId}': ${appRes?.ErrorMessage ?? 'unknown error'}`;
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
    return { ContradictsApproved: contradictsApproved, SupersedesApproved: supersedesApproved };
}

function selectHigherAuthorityTier(
    a: { readonly Name: string | null; readonly Rank: number | null },
    b: { readonly Name: string | null; readonly Rank: number | null },
): { readonly Name: string | null; readonly Rank: number | null } {
    if (a.Rank != null && b.Rank != null) {
        return b.Rank > a.Rank ? b : a;
    }
    if (a.Rank != null) {
        return a;
    }
    if (b.Rank != null) {
        return b;
    }
    return a.Name ? a : b;
}

const TRUST_CEILING_MONOTONIC_RANK: Record<CanonScorerSourceTrustCeiling, number> = {
    'Untrusted External': 0,
    'Provisional User': 1,
    'Verified Active': 2,
    'Approved Canon': 3,
};

function monotonicClampTrustCeiling(
    a: CanonScorerSourceTrustCeiling,
    b: CanonScorerSourceTrustCeiling | null | undefined,
): CanonScorerSourceTrustCeiling {
    if (!b) {
        return a;
    }
    return TRUST_CEILING_MONOTONIC_RANK[b] < TRUST_CEILING_MONOTONIC_RANK[a] ? b : a;
}

function resolveTaxonomyImportFormatCeiling(
    samplerStrategy: string | null | undefined,
    payload: Record<string, unknown> | null,
): CanonScorerSourceTrustCeiling | null {
    if (samplerStrategy !== TAXONOMY_IMPORT_SAMPLER_STRATEGY) {
        return null;
    }
    const format = readStringField(payload, ['importFormat'])?.toLowerCase() ?? '';
    if (format === 'skos' || format === 'w3c-skos' || format === 'apache-ossie') {
        return 'Untrusted External';
    }
    if (format === 'mj-canon-bundle') {
        return 'Provisional User';
    }
    return null;
}

/**
 * Resolves ALL authoritative DB facts for a proposal (shared across Slice 5.1 scorer,
 * Slice 5.3 router, Proposal Ledger, and `MJGraphConceptEntityServer`/`MJGraphEdgeEntityServer` —
 * Findings 587, 591, 624, 625, 627, 630, 631, 634-638, 652-654, 657-659, 670, 673, 674).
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

    const [conceptInfo, edgeInfo] = await Promise.all([
        appliedConceptId ? loadConceptInfoOrThrow(appliedConceptId, readUser, provider) : Promise.resolve(null),
        appliedEdgeId ? loadEdgeInfoOrThrow(appliedEdgeId, readUser, provider) : Promise.resolve(null),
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

    const sourceFacts = await ResolveProposalSourceFactsOrThrow(
        {
            ProposalID: params.ProposalID,
            SamplerStrategy: params.SamplerStrategy ?? null,
            TargetGraphID: authoritativeGraphId,
            AppliedGraphConceptID: appliedConceptId,
            AppliedGraphEdgeID: appliedEdgeId,
            PendingSources: params.PendingSources,
            ProposerUser: params.ProposerUser ?? null,
            ProposerUserID: params.ProposerUserID ?? readStringField(payload, ['proposedByUserId', 'proposedByUserID']),
        },
        readUser,
        provider,
    );

    const effectiveConceptTypeId = conceptInfo?.conceptTypeId ?? readStringField(payload, ['conceptTypeId', 'conceptTypeID']);
    const stage2 = await resolveStage2FactsInOneBatchOrThrow(
        {
            effectiveConceptTypeId,
            knownConceptTypeName: conceptInfo?.conceptTypeName ?? null,
            conceptAuthorityTierId: conceptInfo?.authorityTierId ?? null,
            sourceAuthorityTierId: sourceFacts.SourceAuthorityTierID,
            sourceAuthorityTierName: sourceFacts.SourceAuthorityTierName,
            appliedConceptId,
            graphId: authoritativeGraphId,
        },
        readUser,
        provider,
    );

    const conflictFlags = appliedConceptId
        ? await resolveApprovedConflictFlagsOrThrow(appliedConceptId, stage2.ConflictRows, readUser, provider)
        : { ContradictsApproved: false, SupersedesApproved: false };

    const edgeTypeLower = edgeInfo?.edgeTypeName?.toLowerCase() ?? '';
    const contradictsApproved =
        params.ProposalType === 'Resolve Graph Contradiction' ||
        conflictFlags.ContradictsApproved ||
        (edgeTypeLower === CONTRADICTS_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    const supersedesApproved =
        (SUPERSEDING_PROPOSAL_TYPES.has(params.ProposalType) && conceptInfo?.status === 'Approved') ||
        conflictFlags.SupersedesApproved ||
        (edgeTypeLower === SUPERSEDES_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    // Findings 658, 677 & 695: D61 SourceKind is decided strictly by verified, proposer-readable proposal
    // sources (never overridden by the target concept's tier or SourcedFrom edges, never escaped by citing
    // unverified agent runs, opaque records, self-citations, or unreadable rows, and NEVER escaped via
    // client-writable ProposedPayload.proposalKind). D43 SourceRetraction alerts qualify ONLY when backed
    // by a server-locked Canon Source Retraction Review request (persisted) or the server-internal
    // RaiseCanonSourceRetractionReviews scope (at create time).
    const isSourceRetractionReview =
        params.ProposalType === 'Deprecate Concept' &&
        (params.ProposalID?.trim()
            ? sourceFacts.IsVerifiedSourceRetractionProposal
            : IsInSourceRetractionReviewScope(appliedConceptId));
    const hasQualifyingNonEmployeeSource =
        isSourceRetractionReview || sourceFacts.HasDocumentSource || sourceFacts.HasVerifiedNonEmployeeSource;
    const resolvedSourceKind =
        sourceFacts.ExplicitSourceKind ??
        DeriveDefaultSourceKindFromAuthorityTier(
            stage2.SourceAuthorityTier.Name,
            stage2.SourceAuthorityTier.Rank,
            sourceFacts.HasDocumentSource,
            sourceFacts.HasEmployeeStatementSource,
            hasQualifyingNonEmployeeSource,
        );
    const impactAuthorityTier = selectHigherAuthorityTier(stage2.ConceptAuthorityTier, stage2.SourceAuthorityTier);
    const effectiveSamplerStrategy = sourceFacts.PersistedSamplerStrategy ?? params.SamplerStrategy ?? null;
    const formatCeiling = resolveTaxonomyImportFormatCeiling(effectiveSamplerStrategy, payload);
    let derivedTrustCeiling = monotonicClampTrustCeiling(sourceFacts.DerivedSourceTrustCeiling, formatCeiling);
    if (effectiveSamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY) {
        derivedTrustCeiling = monotonicClampTrustCeiling(derivedTrustCeiling, sourceFacts.PersistedSourceTrustCeiling);
        derivedTrustCeiling = monotonicClampTrustCeiling(derivedTrustCeiling, params.SourceTrustCeiling);
    }

    return {
        GraphID: authoritativeGraphId,
        ConceptTypeName: stage2.ConceptTypeName,
        AuthorityTierName: impactAuthorityTier.Name,
        AuthorityTierRank: impactAuthorityTier.Rank,
        SourceAuthorityTierID: stage2.SourceAuthorityTier.ID ?? null,
        TargetConceptStatus: conceptInfo?.status ?? null,
        TargetEdgeTypeName: edgeInfo?.edgeTypeName ?? null,
        TargetEdgeStatus: edgeInfo?.status ?? null,
        TargetEdgeTouchesApprovedConcept: edgeInfo?.touchesApprovedConcept === true,
        DependentCount: stage2.DependentCount,
        ContradictsApproved: contradictsApproved,
        SupersedesApproved: supersedesApproved,
        ExternalAudienceGraph: stage2.ExternalPolicy.ExternalAudienceGraph,
        AllowAutoApprovalForExternalAudience: stage2.ExternalPolicy.AllowAutoApprovalForExternalAudience,
        ExplicitExternalAudienceGraph: stage2.ExternalPolicy.ExplicitExternalAudienceGraph,
        SourceKind: resolvedSourceKind,
        SourceApproverUserID: sourceFacts.SourceApproverUserID,
        SourceApproverRoleID: sourceFacts.SourceApproverRoleID,
        HasDocumentSource: sourceFacts.HasDocumentSource,
        DerivedSourceTrustCeiling: derivedTrustCeiling,
        DerivedDistinctUserCount: sourceFacts.DerivedDistinctUserCount,
        EvidenceSourceCount: sourceFacts.EvidenceSourceCount,
        SourcesVerifiedFromDb: sourceFacts.SourcesVerifiedFromDb,
        DerivedTrustTierByPendingIndex: sourceFacts.DerivedTrustTierByPendingIndex,
    };
}

/**
 * Builds the deterministic D29 {@link ProposalScoringInput} from {@link ResolveAuthoritativeProposalFacts},
 * recording honest per-field `SignalProvenance` (`'Read'` iff derived from stored DB rows/locked columns,
 * `'Absent'` when an optional read-only signal is null, `'Asserted'` for caller hints — Findings 625, 638 & 671).
 */
export async function ResolveCanonProposalScoringInput(
    params: ResolveProposalScoringInputParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ScoringInput: ProposalScoringInput; readonly Facts: AuthoritativeProposalFacts }> {
    // Finding 676: NEVER substitute `contextUser` (saver/steward/system) when `ProposerUser` is
    // explicitly `null` or when `ProposerUserID` belongs to a different user — resolve readability as the proposer!
    const effectiveProposerId = params.ProposerUserID?.trim() || contextUser?.ID || null;
    const effectiveProposerUser =
        params.ProposerUser !== undefined
            ? params.ProposerUser
            : effectiveProposerId && contextUser?.ID && UUIDsEqual(effectiveProposerId, contextUser.ID)
              ? contextUser
              : null;
    const facts = await ResolveAuthoritativeProposalFacts(
        {
            ...params,
            ProposerUser: effectiveProposerUser,
            ProposerUserID: effectiveProposerId,
        },
        provider,
    );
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
        ReplayWinDelta: params.ReplayWinDelta != null ? 'Read' : 'Absent',
        SourceAuthorityTierRank: facts.AuthorityTierRank != null ? 'Read' : 'Absent',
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
