/**
 * @fileoverview Single authoritative DB/metadata fact resolver shared by:
 * - Slice 5.1 D29 Impact & Confidence Scorer ({@link ResolveCanonProposalScoringInput})
 * - Slice 5.3 Promotion Router & Entity Servers ({@link ResolveAuthoritativeProposalFacts})
 *
 * Security & fail-closed invariants (Findings 587, 591, 624, 625, 627, 630, 631):
 * 1. Impact and D32 facts (`ConceptTypeName`, `DependentCount`, `ContradictsApproved`,
 *    `SupersedesApproved`, `ExternalAudienceGraph`, `AllowAutoApprovalForExternalAudience`,
 *    `SourceTrustCeiling`, `SourceKind`, `HasDocumentSource`) are NEVER read from caller hints.
 * 2. All DB lookups run as the system user (`WellKnownUserSource.Instance.GetSystemUser`) and
 *    fail closed (log error and throw) on missing system user, failed `InnerLoad`, or failed
 *    `RunView` — never silently lowering impact or bypassing D32 on read failure.
 * 3. Proposals targeting an existing concept (`Revise Concept`, `Update Concept Profile`,
 *    `Deprecate Concept`, `Add Synonym`) MUST carry relational `AppliedGraphConceptID` (payload-only
 *    `conceptId` is refused).
 * 4. Graph external-audience exposure & auto-approval opt-in live on the target graph
 *    (`MJ: Graph Decision Classes` `'Graph:ExternalAudience'` gated to direct human Owner/Approve,
 *    plus `MJ: Graph Permissions` external/guest/public principals).
 * 5. `DependentCount` uses `ResultType: 'count_only'` over structural/dependency edges, excluding
 *    provenance (`SourcedFrom`) and conflict/lifecycle (`Contradicts`, `Supersedes`) edges.
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalSourceEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
    MJGraphPermissionEntity,
} from '../generated/entity_subclasses';
import {
    type CanonScorerProposalType,
    type CanonScorerSourceTrustCeiling,
    type ProposalScoringInput,
} from './CanonProposalScorer';
import { GraphEngine } from './GraphEngine';
import { ResolveGraphOverlaySourcePolicy, type CanonSourceKind } from './GraphOverlayConfig';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const PROPOSAL_SOURCES_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';

const CONTRADICTS_EDGE_TYPE_LOWER = 'contradicts';
const SUPERSEDES_EDGE_TYPE_LOWER = 'supersedes';
const SOURCED_FROM_EDGE_TYPE_LOWER = 'sourcedfrom';

/**
 * Reserved `MJ: Graph Decision Classes.DecisionClass` key governing external-audience exposure
 * and auto-approval opt-in on a graph (Finding 591 / D32).
 *
 * Because it lives in `MJ: Graph Decision Classes`, `MJGraphDecisionClassEntityServer` (Frozen
 * Test #12) ensures ONLY a direct human client request from an `Owner` or per-graph `Approve`
 * holder can create or modify it:
 * - `Mode = 'Review'` -> graph is external-audience; D32 blocks auto-approval.
 * - `Mode = 'Auto' | 'Auto With Audit'` -> graph is external-audience with explicit human opt-in.
 */
export const GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS = 'Graph:ExternalAudience';

/**
 * Edge types excluded from downstream `DependentCount` (Finding 630):
 * - `'SourcedFrom'`: upstream evidence provenance (not a downstream dependent)
 * - `'Contradicts'` / `'Supersedes'`: conflict/lifecycle markers tracked separately by D32
 * All other active structural edges (`DependsOn`, `Defines`, `Measures`, `Describes`, `RelatesTo`,
 * `BroaderThan`, `NarrowerThan`, `SameAs`, etc.) referencing the concept count as dependents.
 */
export const NON_DEPENDENT_EDGE_TYPES = ['SourcedFrom', 'Contradicts', 'Supersedes'] as const;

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

const EXTERNAL_PRINCIPAL_PATTERN = /\b(external|guest|public|anonymous|partner|customer)\b/i;

const SOURCE_KIND_STRICTNESS: Record<CanonSourceKind, number> = {
    OrganizingPolicy: 4,
    ProcessDocumentation: 3,
    EmployeeStatement: 2,
    GeneralReference: 1,
};

/**
 * Optional caller/extractor confidence hints (Finding 625).
 * Strictly limited to asserted confidence signals — NEVER accepted for Impact or D32 facts.
 */
export interface CanonProposalScoringSignals {
    /** Extractor/model-reported confidence in `[0, 1]` (recorded as `'Asserted'` provenance). */
    readonly ExtractionConfidence?: number | null;
    /** Number of independent proposer models agreeing on the claim (recorded as `'Asserted'`). */
    readonly CrossModelAgreementCount?: number | null;
    /** Whether the claim came from a single high-temperature outlier generator (`'Asserted'`). */
    readonly IsSingleModelOutlier?: boolean | null;
    /** Optional historical human-AI agreement rate for this class (`'Asserted'`). */
    readonly ClassHistoricalAgreementRate?: number | null;
}

/** Minimal source reference shape accepted before `ProposalSources` rows are saved on create. */
export interface PendingProposalSourceRef {
    readonly Kind: 'Note' | 'AgentRun' | 'ConversationDetail' | 'GraphConcept' | 'GraphEdge' | 'Record';
    readonly EntityID?: string;
    readonly RecordID?: string;
}

/** Parameters to {@link ResolveAuthoritativeProposalFacts} and {@link ResolveCanonProposalScoringInput}. */
export interface ResolveProposalScoringInputParams {
    readonly ProposalID?: string | null;
    readonly ProposalType: CanonScorerProposalType;
    readonly GraphID?: string | null;
    readonly SourceTrustCeiling: CanonScorerSourceTrustCeiling;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ProposedPayload?: Record<string, unknown> | string | null;
    /** Unsaved sources being attached in the same `RecordCanonProposal` transaction. */
    readonly PendingSources?: readonly PendingProposalSourceRef[] | null;
    readonly DistinctUserCount?: number | null;
    readonly ReplayWinDelta?: number | null;
    readonly ScoringSignals?: CanonProposalScoringSignals | null;
}

/** Graph-level external-audience exposure & human opt-in policy (Finding 591 / D32). */
export interface GraphExternalAudiencePolicy {
    readonly ExternalAudienceGraph: boolean;
    readonly AllowAutoApprovalForExternalAudience: boolean;
}

/** Complete authoritative DB facts resolved for one proposal (shared by Scorer, Router, Entity Servers). */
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
    readonly SourceKind: CanonSourceKind;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly HasDocumentSource: boolean;
    readonly EvidenceSourceCount: number;
}

interface ProviderWithRunView extends IMetadataProvider {
    RunView?: unknown;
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
 *
 * - `Bylaws` / `Board Policy` (`Rank >= 80`) -> `'OrganizingPolicy'`
 * - `Executive SOP` / `Department Practice` (`Rank >= 40`) -> `'ProcessDocumentation'`
 * - `Reference` (`Rank >= 20`) -> `'GeneralReference'`
 * - `Inferred` (`Rank < 20`) or unranked -> `'EmployeeStatement'` when sourced from an employee
 *   statement (`Note` / `ConversationDetail`) without a document source, otherwise `'GeneralReference'`.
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
 * (`MJ: Graph Decision Classes` `'Graph:ExternalAudience'` and `MJ: Graph Permissions`), failing
 * closed on any read error (Findings 591 & 627).
 */
export async function ResolveGraphExternalAudiencePolicy(
    graphId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<GraphExternalAudiencePolicy> {
    const trimmedGraphId = graphId?.trim() ?? '';
    if (!trimmedGraphId || !canRunView(provider)) {
        return { ExternalAudienceGraph: false, AllowAutoApprovalForExternalAudience: false };
    }
    const safeGraphId = EscapeSQLString(trimmedGraphId);
    let externalByClassRow = false;
    let optInByHumanApprover = false;

    if (provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY)) {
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
        if (row) {
            externalByClassRow = true;
            optInByHumanApprover = row.Mode === 'Auto' || row.Mode === 'Auto With Audit';
        }
    }

    let externalByPermission = false;
    if (provider.EntityByName?.(GRAPH_PERMISSIONS_ENTITY)) {
        const permRes = await RunView.FromMetadataProvider(provider).RunView<
            Pick<MJGraphPermissionEntity, 'ID' | 'Role' | 'User' | 'PermissionLevel'>
        >(
            {
                EntityName: GRAPH_PERMISSIONS_ENTITY,
                Fields: ['ID', 'Role', 'User', 'PermissionLevel'],
                ExtraFilter: `[GraphID] = '${safeGraphId}' AND [PermissionLevel] <> 'None'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!permRes.Success) {
            const msg = `Failed reading graph permissions for external-audience check on graph '${trimmedGraphId}': ${permRes.ErrorMessage}`;
            LogError(`ResolveGraphExternalAudiencePolicy: ${msg}`);
            throw new Error(msg);
        }
        for (const perm of permRes.Results ?? []) {
            if (
                (perm.Role && EXTERNAL_PRINCIPAL_PATTERN.test(perm.Role)) ||
                (perm.User && EXTERNAL_PRINCIPAL_PATTERN.test(perm.User))
            ) {
                externalByPermission = true;
                break;
            }
        }
    }

    return {
        ExternalAudienceGraph: externalByClassRow || externalByPermission,
        AllowAutoApprovalForExternalAudience: optInByHumanApprover,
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
    const edgeTypeName =
        edge.EdgeType?.trim() ||
        GraphEngine.Instance.EdgeTypes.find((et) => UUIDsEqual(et.ID, edge.EdgeTypeID))?.Name?.trim() ||
        null;

    let touchesApprovedConcept = false;
    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    const conceptEndpointIds: string[] = [];
    if (edge.SourceRecordID?.trim() && (!conceptsEntityId || UUIDsEqual(edge.SourceEntityID, conceptsEntityId))) {
        conceptEndpointIds.push(edge.SourceRecordID.trim());
    }
    if (edge.TargetRecordID?.trim() && (!conceptsEntityId || UUIDsEqual(edge.TargetEntityID, conceptsEntityId))) {
        conceptEndpointIds.push(edge.TargetRecordID.trim());
    }
    if (conceptEndpointIds.length > 0 && canRunView(provider) && provider.EntityByName?.(CONCEPTS_ENTITY)) {
        const inList = conceptEndpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                ResultType: 'count_only',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success) {
            const msg = `Failed checking approved endpoints for edge '${edgeId}': ${res.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        touchesApprovedConcept = (res.TotalRowCount ?? 0) > 0;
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
    if (!conceptTypeId) {
        return null;
    }
    const cached = GraphEngine.Instance.ConceptTypes.find((t) => UUIDsEqual(t.ID, conceptTypeId));
    if (cached?.Name) {
        return cached.Name.trim();
    }
    if (!canRunView(provider) || !provider.EntityByName?.(CONCEPT_TYPES_ENTITY)) {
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
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Name: string | null; readonly Rank: number | null }> {
    if (!authorityTierId) {
        return { Name: null, Rank: null };
    }
    const cached = GraphEngine.Instance.AuthorityTiers.find((t) => UUIDsEqual(t.ID, authorityTierId));
    if (cached) {
        return {
            Name: cached.Name?.trim() || null,
            Rank: typeof cached.Rank === 'number' && Number.isFinite(cached.Rank) ? cached.Rank : null,
        };
    }
    if (!canRunView(provider) || !provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        return { Name: null, Rank: null };
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Rank'>>(
        {
            EntityName: AUTHORITY_TIERS_ENTITY,
            Fields: ['ID', 'Name', 'Rank'],
            ExtraFilter: `[ID] = '${EscapeSQLString(authorityTierId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        readUser,
    );
    if (!res.Success) {
        const msg = `Failed resolving authority tier '${authorityTierId}': ${res.ErrorMessage}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    const row = res.Results?.[0];
    return {
        Name: row?.Name?.trim() || null,
        Rank: typeof row?.Rank === 'number' && Number.isFinite(row.Rank) ? row.Rank : null,
    };
}

/**
 * Counts downstream dependent structural edges via `ResultType: 'count_only'` (excluding provenance
 * and conflict/lifecycle edges in {@link NON_DEPENDENT_EDGE_TYPES}) and checks whether any active
 * `Contradicts` edge connects `conceptId` to an `Approved` concept (Findings 625, 627, 630).
 */
async function resolveConceptEdgeFactsOrThrow(
    conceptId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly DependentCount: number; readonly ContradictsApproved: boolean }> {
    if (!canRunView(provider) || !provider.EntityByName?.(EDGES_ENTITY)) {
        return { DependentCount: 0, ContradictsApproved: false };
    }
    const safeId = EscapeSQLString(conceptId);
    const excludedList = NON_DEPENDENT_EDGE_TYPES.map((t) => `'${t}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);

    const depRes = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID'>>(
        {
            EntityName: EDGES_ENTITY,
            ExtraFilter:
                `([SourceRecordID] = '${safeId}' OR [TargetRecordID] = '${safeId}') ` +
                `AND [Status] IN ('Approved', 'Provisional', 'Proposed') ` +
                `AND [EdgeType] NOT IN (${excludedList})`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        readUser,
    );
    if (!depRes.Success) {
        const msg = `Failed counting dependent edges for concept '${conceptId}': ${depRes.ErrorMessage}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    const dependentCount = depRes.TotalRowCount ?? 0;

    const contraRes = await rv.RunView<Pick<MJGraphEdgeEntity, 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>>(
        {
            EntityName: EDGES_ENTITY,
            Fields: ['SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
            ExtraFilter:
                `([SourceRecordID] = '${safeId}' OR [TargetRecordID] = '${safeId}') ` +
                `AND [EdgeType] = 'Contradicts' ` +
                `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
            IgnoreMaxRows: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!contraRes.Success) {
        const msg = `Failed reading Contradicts edges for concept '${conceptId}': ${contraRes.ErrorMessage}`;
        LogError(`CanonProposalScoringInputsResolver: ${msg}`);
        throw new Error(msg);
    }
    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    const counterparts: string[] = [];
    for (const row of contraRes.Results ?? []) {
        const otherIsTarget = UUIDsEqual(row.SourceRecordID, conceptId);
        const otherEntityId = otherIsTarget ? row.TargetEntityID : row.SourceEntityID;
        const otherRecordId = otherIsTarget ? row.TargetRecordID : row.SourceRecordID;
        if (otherRecordId?.trim() && (!conceptsEntityId || UUIDsEqual(otherEntityId, conceptsEntityId))) {
            counterparts.push(otherRecordId.trim());
        }
    }
    let contradictsApproved = false;
    if (counterparts.length > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
        const inList = counterparts.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const appRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                ResultType: 'count_only',
                BypassCache: true,
            },
            readUser,
        );
        if (!appRes.Success) {
            const msg = `Failed verifying approved counterparts of Contradicts edges for concept '${conceptId}': ${appRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        contradictsApproved = (appRes.TotalRowCount ?? 0) > 0;
    }

    return { DependentCount: dependentCount, ContradictsApproved: contradictsApproved };
}

interface ResolvedDocumentAndSourcePolicy {
    readonly HasDocumentSource: boolean;
    readonly HasEmployeeStatementSource: boolean;
    readonly ExplicitSourceKind: CanonSourceKind | null;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly EvidenceSourceCount: number;
}

async function resolveDocumentAndSourcePolicyOrThrow(
    params: ResolveProposalScoringInputParams,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedDocumentAndSourcePolicy> {
    const itemsEntityId = provider.EntityByName?.(CONTENT_ITEMS_ENTITY)?.ID ?? null;
    const chunksEntityId = provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)?.ID ?? null;
    const notesEntityId = provider.EntityByName?.('MJ: AI Agent Notes')?.ID ?? null;
    const convDetailsEntityId = provider.EntityByName?.('MJ: Conversation Details')?.ID ?? null;
    const contentItemIds = new UUIDSet();
    const contentChunkIds = new UUIDSet();
    let evidenceSourceCount = 0;
    let hasEmployeeStatementSource = false;

    if (params.PendingSources) {
        evidenceSourceCount = params.PendingSources.length;
        for (const src of params.PendingSources) {
            if (src.Kind === 'Note' || src.Kind === 'ConversationDetail') {
                hasEmployeeStatementSource = true;
            } else if (src.Kind === 'Record' && src.EntityID && src.RecordID?.trim()) {
                if (itemsEntityId && UUIDsEqual(src.EntityID, itemsEntityId)) {
                    contentItemIds.Add(src.RecordID.trim());
                } else if (chunksEntityId && UUIDsEqual(src.EntityID, chunksEntityId)) {
                    contentChunkIds.Add(src.RecordID.trim());
                } else if (
                    (notesEntityId && UUIDsEqual(src.EntityID, notesEntityId)) ||
                    (convDetailsEntityId && UUIDsEqual(src.EntityID, convDetailsEntityId))
                ) {
                    hasEmployeeStatementSource = true;
                }
            }
        }
    } else if (params.ProposalID?.trim() && canRunView(provider) && provider.EntityByName?.(PROPOSAL_SOURCES_ENTITY)) {
        const srcRes = await RunView.FromMetadataProvider(provider).RunView<
            Pick<
                MJAIAgentLearningCycleProposalSourceEntity,
                'ID' | 'SourceNoteID' | 'SourceConversationDetailID' | 'SourceEntityID' | 'SourceRecordID'
            >
        >(
            {
                EntityName: PROPOSAL_SOURCES_ENTITY,
                Fields: ['ID', 'SourceNoteID', 'SourceConversationDetailID', 'SourceEntityID', 'SourceRecordID'],
                ExtraFilter: `[ProposalID] = '${EscapeSQLString(params.ProposalID.trim())}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!srcRes.Success) {
            const msg = `Failed reading proposal sources for proposal '${params.ProposalID}': ${srcRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        const rows = srcRes.Results ?? [];
        evidenceSourceCount = rows.length;
        for (const row of rows) {
            if (row.SourceNoteID || row.SourceConversationDetailID) {
                hasEmployeeStatementSource = true;
            }
            if (row.SourceEntityID && row.SourceRecordID?.trim()) {
                if (itemsEntityId && UUIDsEqual(row.SourceEntityID, itemsEntityId)) {
                    contentItemIds.Add(row.SourceRecordID.trim());
                } else if (chunksEntityId && UUIDsEqual(row.SourceEntityID, chunksEntityId)) {
                    contentChunkIds.Add(row.SourceRecordID.trim());
                } else if (
                    (notesEntityId && UUIDsEqual(row.SourceEntityID, notesEntityId)) ||
                    (convDetailsEntityId && UUIDsEqual(row.SourceEntityID, convDetailsEntityId))
                ) {
                    hasEmployeeStatementSource = true;
                }
            }
        }
    }

    // Also inspect SourcedFrom edges on target concept (if present) for linked Content Items / Chunks
    const conceptId = params.AppliedGraphConceptID?.trim() ?? '';
    if (conceptId && canRunView(provider) && provider.EntityByName?.(EDGES_ENTITY) && (itemsEntityId || chunksEntityId)) {
        const sfRes = await RunView.FromMetadataProvider(provider).RunView<
            Pick<MJGraphEdgeEntity, 'TargetEntityID' | 'TargetRecordID'>
        >(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['TargetEntityID', 'TargetRecordID'],
                ExtraFilter:
                    `[SourceRecordID] = '${EscapeSQLString(conceptId)}' ` +
                    `AND [EdgeType] = 'SourcedFrom' ` +
                    `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!sfRes.Success) {
            const msg = `Failed reading SourcedFrom provenance edges for concept '${conceptId}': ${sfRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        for (const row of sfRes.Results ?? []) {
            if (row.TargetEntityID && row.TargetRecordID?.trim()) {
                if (itemsEntityId && UUIDsEqual(row.TargetEntityID, itemsEntityId)) {
                    contentItemIds.Add(row.TargetRecordID.trim());
                } else if (chunksEntityId && UUIDsEqual(row.TargetEntityID, chunksEntityId)) {
                    contentChunkIds.Add(row.TargetRecordID.trim());
                }
            }
        }
    }

    const hasDocumentSource = contentItemIds.Size > 0 || contentChunkIds.Size > 0;
    if (!hasDocumentSource || !canRunView(provider)) {
        return {
            HasDocumentSource: hasDocumentSource,
            HasEmployeeStatementSource: hasEmployeeStatementSource,
            ExplicitSourceKind: null,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            EvidenceSourceCount: evidenceSourceCount,
        };
    }

    // Resolve chunk -> ContentItemID -> ContentSourceID -> GraphOverlay policy
    const rv = RunView.FromMetadataProvider(provider);
    if (contentChunkIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)) {
        const inList = Array.from(contentChunkIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const chunkRes = await rv.RunView<Pick<MJContentItemChunkEntity, 'ContentItemID'>>(
            {
                EntityName: CONTENT_ITEM_CHUNKS_ENTITY,
                Fields: ['ContentItemID'],
                ExtraFilter: `[ID] IN (${inList})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!chunkRes.Success) {
            const msg = `Failed resolving content chunks to content items: ${chunkRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        for (const row of chunkRes.Results ?? []) {
            if (row.ContentItemID?.trim()) {
                contentItemIds.Add(row.ContentItemID.trim());
            }
        }
    }

    const contentSourceIds = new UUIDSet();
    if (contentItemIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEMS_ENTITY)) {
        const inList = Array.from(contentItemIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const itemRes = await rv.RunView<Pick<MJContentItemEntity, 'ContentSourceID'>>(
            {
                EntityName: CONTENT_ITEMS_ENTITY,
                Fields: ['ContentSourceID'],
                ExtraFilter: `[ID] IN (${inList})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!itemRes.Success) {
            const msg = `Failed resolving content items to content sources: ${itemRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        for (const row of itemRes.Results ?? []) {
            if (row.ContentSourceID?.trim()) {
                contentSourceIds.Add(row.ContentSourceID.trim());
            }
        }
    }

    let strictestKind: CanonSourceKind | null = null;
    let approverUserId: string | null = null;
    let approverRoleId: string | null = null;
    if (contentSourceIds.Size > 0 && provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        const inList = Array.from(contentSourceIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const csRes = await rv.RunView<Pick<MJContentSourceEntity, 'ID' | 'Configuration'>>(
            {
                EntityName: CONTENT_SOURCES_ENTITY,
                Fields: ['ID', 'Configuration'],
                ExtraFilter: `[ID] IN (${inList})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!csRes.Success) {
            const msg = `Failed reading Content Source configurations: ${csRes.ErrorMessage}`;
            LogError(`CanonProposalScoringInputsResolver: ${msg}`);
            throw new Error(msg);
        }
        for (const cs of csRes.Results ?? []) {
            const policy = ResolveGraphOverlaySourcePolicy(cs.Configuration);
            if (
                policy.SourceKind &&
                (!strictestKind || SOURCE_KIND_STRICTNESS[policy.SourceKind] > SOURCE_KIND_STRICTNESS[strictestKind])
            ) {
                strictestKind = policy.SourceKind;
            }
            if (!approverUserId && policy.SourceApproverUserID) {
                approverUserId = policy.SourceApproverUserID;
            }
            if (!approverRoleId && policy.SourceApproverRoleID) {
                approverRoleId = policy.SourceApproverRoleID;
            }
        }
    }

    return {
        HasDocumentSource: hasDocumentSource,
        HasEmployeeStatementSource: hasEmployeeStatementSource,
        ExplicitSourceKind: strictestKind,
        SourceApproverUserID: approverUserId,
        SourceApproverRoleID: approverRoleId,
        EvidenceSourceCount: evidenceSourceCount,
    };
}

/**
 * Resolves ALL authoritative DB facts for a proposal (shared across Slice 5.1 scorer,
 * Slice 5.3 router, and `MJGraphConceptEntityServer`/`MJGraphEdgeEntityServer` — Findings 587,
 * 591, 624, 625, 627, 630, 631).
 */
export async function ResolveAuthoritativeProposalFacts(
    params: ResolveProposalScoringInputParams,
    provider: IMetadataProvider,
): Promise<AuthoritativeProposalFacts> {
    const appliedConceptId = params.AppliedGraphConceptID?.trim() || null;
    const appliedEdgeId = params.AppliedGraphEdgeID?.trim() || null;

    // Finding 624: refuse proposals targeting an existing concept only via ProposedPayload.conceptId.
    if (PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET.has(params.ProposalType) && !appliedConceptId) {
        throw new Error(
            `Proposal type '${params.ProposalType}' requires relational AppliedGraphConceptID; payload-only conceptId targets are refused (Finding 624).`,
        );
    }

    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const payload = parsePayloadObject(params.ProposedPayload);

    const conceptInfo = appliedConceptId ? await loadConceptInfoOrThrow(appliedConceptId, readUser, provider) : null;
    const edgeInfo = appliedEdgeId ? await loadEdgeInfoOrThrow(appliedEdgeId, readUser, provider) : null;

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

    const effectiveConceptTypeId = conceptInfo?.conceptTypeId ?? readStringField(payload, ['conceptTypeId', 'conceptTypeID']);
    const conceptTypeName =
        conceptInfo?.conceptTypeName ?? (await resolveConceptTypeNameOrThrow(effectiveConceptTypeId, readUser, provider));

    const effectiveAuthorityTierId = conceptInfo?.authorityTierId ?? readStringField(payload, ['authorityTierId', 'authorityTierID']);
    const authorityTier = await resolveAuthorityTierOrThrow(effectiveAuthorityTierId, readUser, provider);

    const conceptEdgeFacts = appliedConceptId
        ? await resolveConceptEdgeFactsOrThrow(appliedConceptId, readUser, provider)
        : { DependentCount: 0, ContradictsApproved: false };

    const edgeTypeLower = edgeInfo?.edgeTypeName?.toLowerCase() ?? '';
    const contradictsApproved =
        params.ProposalType === 'Resolve Graph Contradiction' ||
        conceptEdgeFacts.ContradictsApproved ||
        (edgeTypeLower === CONTRADICTS_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    const supersedesApproved =
        (SUPERSEDING_PROPOSAL_TYPES.has(params.ProposalType) && conceptInfo?.status === 'Approved') ||
        (edgeTypeLower === SUPERSEDES_EDGE_TYPE_LOWER && edgeInfo?.touchesApprovedConcept === true);

    const externalPolicy = await ResolveGraphExternalAudiencePolicy(authoritativeGraphId, readUser, provider);
    const docPolicy = await resolveDocumentAndSourcePolicyOrThrow(params, readUser, provider);
    const resolvedSourceKind =
        docPolicy.ExplicitSourceKind ??
        DeriveDefaultSourceKindFromAuthorityTier(
            authorityTier.Name,
            authorityTier.Rank,
            docPolicy.HasDocumentSource,
            docPolicy.HasEmployeeStatementSource,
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
        SourceKind: resolvedSourceKind,
        SourceApproverUserID: docPolicy.SourceApproverUserID,
        SourceApproverRoleID: docPolicy.SourceApproverRoleID,
        HasDocumentSource: docPolicy.HasDocumentSource,
        EvidenceSourceCount: docPolicy.EvidenceSourceCount,
    };
}

/**
 * Builds the deterministic D29 {@link ProposalScoringInput} from {@link ResolveAuthoritativeProposalFacts}
 * (strictly DB-read for all Impact inputs; explicitly labelled asserted hints for model confidence).
 */
export async function ResolveCanonProposalScoringInput(
    params: ResolveProposalScoringInputParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ScoringInput: ProposalScoringInput; readonly Facts: AuthoritativeProposalFacts }> {
    const facts = await ResolveAuthoritativeProposalFacts(params, provider);
    const payload = parsePayloadObject(params.ProposedPayload);
    const signals = params.ScoringSignals ?? null;

    const extractionConfidence =
        signals?.ExtractionConfidence ?? readNumericField(payload, ['confidence', 'extractionConfidence']);
    const distinctUserCount =
        typeof params.DistinctUserCount === 'number' && Number.isFinite(params.DistinctUserCount)
            ? Math.max(0, Math.floor(params.DistinctUserCount))
            : contextUser?.ID
              ? 1
              : 0;

    return {
        Facts: facts,
        ScoringInput: {
            ProposalType: params.ProposalType,
            ConceptTypeName: facts.ConceptTypeName,
            DependentCount: facts.DependentCount,
            ContradictsApproved: facts.ContradictsApproved,
            SupersedesApproved: facts.SupersedesApproved,
            ExternalAudienceGraph: facts.ExternalAudienceGraph,
            SourceTrustCeiling: params.SourceTrustCeiling,
            SourceAuthorityTierRank: facts.AuthorityTierRank,
            DistinctUserCount: distinctUserCount,
            CrossModelAgreementCount: signals?.CrossModelAgreementCount ?? 1,
            IsSingleModelOutlier: signals?.IsSingleModelOutlier === true,
            ExtractionConfidence: extractionConfidence,
            EvidenceSourceCount: facts.EvidenceSourceCount,
            ReplayWinDelta: params.ReplayWinDelta ?? null,
            ClassHistoricalAgreementRate: signals?.ClassHistoricalAgreementRate ?? null,
        },
    };
}
