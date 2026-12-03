/**
 * @fileoverview Authoritative DB/metadata input resolver and server-scoped re-scorer for
 * D29 Impact & Confidence scoring (Slice 5.1).
 *
 * Resolves `ConceptTypeName`, `SourceAuthorityTierRank`, `DependentCount`, `ContradictsApproved`,
 * `SupersedesApproved`, `DistinctUserCount`, `EvidenceSourceCount`, and `ExtractionConfidence`
 * from authoritative stored records (`MJ: Graph Concepts`, `MJ: Graph Edges`,
 * `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`) before falling back to caller hints.
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    LogWarning,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import {
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    StampProposalImpactAndConfidence,
    type CanonScorerProposalType,
    type CanonScorerSourceTrustCeiling,
    type ProposalImpactAndConfidenceResult,
    type ProposalScoringInput,
} from './CanonProposalScorer';
import { GraphEngine } from './GraphEngine';

const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';
const CONTRADICTS_EDGE_TYPE_LOWER = 'contradicts';
const SUPERSEDING_PROPOSAL_TYPES: ReadonlySet<CanonScorerProposalType> = new Set([
    'Deprecate Concept',
    'Supersede Notes',
    'Revise Concept',
]);

/** Optional caller/pipeline scoring hints used only when authoritative DB lookup is unavailable. */
export interface CanonProposalScoringSignals {
    readonly ConceptTypeName?: string | null;
    readonly DependentCount?: number | null;
    readonly ContradictsApproved?: boolean | null;
    readonly SupersedesApproved?: boolean | null;
    readonly ExternalAudienceGraph?: boolean | null;
    readonly SourceAuthorityTierRank?: number | null;
    readonly DistinctUserCount?: number | null;
    readonly CrossModelAgreementCount?: number | null;
    readonly IsSingleModelOutlier?: boolean | null;
    readonly ExtractionConfidence?: number | null;
    readonly EvidenceSourceCount?: number | null;
    readonly ReplayWinDelta?: number | null;
    readonly ClassHistoricalAgreementRate?: number | null;
}

/** Parameters for {@link ResolveCanonProposalScoringInput}. */
export interface ResolveProposalScoringInputParams {
    readonly ProposalType: CanonScorerProposalType;
    readonly SourceTrustCeiling: CanonScorerSourceTrustCeiling;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ProposedPayload?: Record<string, unknown> | string | null;
    readonly EvidenceSourceCount?: number | null;
    readonly DistinctUserCount?: number | null;
    readonly ReplayWinDelta?: number | null;
    readonly ScoringSignals?: CanonProposalScoringSignals | null;
}

interface ResolvedTargetConceptFacts {
    readonly conceptTypeId: string | null;
    readonly conceptTypeName: string | null;
    readonly authorityTierId: string | null;
    readonly status: MJGraphConceptEntity['Status'] | null;
}

interface ResolvedEdgeFacts {
    readonly dependentCount: number;
    readonly contradictsApproved: boolean;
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

async function resolveReadUser(contextUser: UserInfo, provider: IMetadataProvider): Promise<UserInfo> {
    try {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (systemUser) {
            return systemUser;
        }
    } catch {
        // Fall back to authenticated contextUser when WellKnownUserSource is unconfigured in unit tests.
    }
    return contextUser;
}

async function loadTargetConceptFacts(
    conceptId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedTargetConceptFacts> {
    const trimmedId = conceptId?.trim() ?? '';
    if (!trimmedId || typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(CONCEPTS_ENTITY)) {
        return { conceptTypeId: null, conceptTypeName: null, authorityTierId: null, status: null };
    }
    try {
        const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPTS_ENTITY, readUser);
        if (!(await concept.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
            return { conceptTypeId: null, conceptTypeName: null, authorityTierId: null, status: null };
        }
        return {
            conceptTypeId: concept.ConceptTypeID ?? null,
            conceptTypeName: concept.ConceptType?.trim() || null,
            authorityTierId: concept.AuthorityTierID ?? null,
            status: concept.Status ?? null,
        };
    } catch (err: unknown) {
        LogWarning(
            `ResolveCanonProposalScoringInput: failed loading target concept '${trimmedId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return { conceptTypeId: null, conceptTypeName: null, authorityTierId: null, status: null };
    }
}

async function resolveConceptTypeNameById(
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
    try {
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
        return res.Success && res.Results?.[0]?.Name ? res.Results[0].Name.trim() : null;
    } catch (err: unknown) {
        LogWarning(
            `ResolveCanonProposalScoringInput: failed resolving concept type '${conceptTypeId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

async function resolveAuthorityTierRankById(
    authorityTierId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number | null> {
    if (!authorityTierId) {
        return null;
    }
    const cached = GraphEngine.Instance.AuthorityTiers.find((t) => UUIDsEqual(t.ID, authorityTierId));
    if (cached && typeof cached.Rank === 'number' && Number.isFinite(cached.Rank)) {
        return cached.Rank;
    }
    if (!canRunView(provider) || !provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        return null;
    }
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphAuthorityTierEntity, 'ID' | 'Rank'>>(
            {
                EntityName: AUTHORITY_TIERS_ENTITY,
                Fields: ['ID', 'Rank'],
                ExtraFilter: `[ID] = '${EscapeSQLString(authorityTierId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            readUser,
        );
        const rank = res.Success ? res.Results?.[0]?.Rank : undefined;
        return typeof rank === 'number' && Number.isFinite(rank) ? rank : null;
    } catch (err: unknown) {
        LogWarning(
            `ResolveCanonProposalScoringInput: failed resolving authority tier '${authorityTierId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

async function resolveConceptEdgeFacts(
    conceptId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedEdgeFacts | null> {
    const trimmedId = conceptId?.trim() ?? '';
    if (!trimmedId || !canRunView(provider) || !provider.EntityByName?.(EDGES_ENTITY)) {
        return null;
    }
    const conceptsEntityId = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null;
    try {
        const safeId = EscapeSQLString(trimmedId);
        const res = await RunView.FromMetadataProvider(provider).RunView<
            Pick<MJGraphEdgeEntity, 'ID' | 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'>
        >(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['ID', 'EdgeType', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', 'Status'],
                ExtraFilter: `([SourceRecordID] = '${safeId}' OR [TargetRecordID] = '${safeId}') AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success || !res.Results) {
            return null;
        }
        const rows = res.Results;
        let contradictsApproved = false;
        const counterpartConceptIds: string[] = [];
        for (const row of rows) {
            if ((row.EdgeType ?? '').trim().toLowerCase() !== CONTRADICTS_EDGE_TYPE_LOWER) {
                continue;
            }
            const otherIsTarget = UUIDsEqual(row.SourceRecordID, trimmedId);
            const otherEntityId = otherIsTarget ? row.TargetEntityID : row.SourceEntityID;
            const otherRecordId = otherIsTarget ? row.TargetRecordID : row.SourceRecordID;
            if (otherRecordId && (!conceptsEntityId || UUIDsEqual(otherEntityId, conceptsEntityId))) {
                counterpartConceptIds.push(otherRecordId);
            }
        }
        if (counterpartConceptIds.length > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
            const inList = counterpartConceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const approvedCheck = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptEntity, 'ID'>>(
                {
                    EntityName: CONCEPTS_ENTITY,
                    Fields: ['ID'],
                    ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                readUser,
            );
            contradictsApproved = Boolean(approvedCheck.Success && approvedCheck.Results && approvedCheck.Results.length > 0);
        }
        return { dependentCount: rows.length, contradictsApproved };
    } catch (err: unknown) {
        LogWarning(
            `ResolveCanonProposalScoringInput: failed querying dependent edges for concept '${trimmedId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

async function resolveAppliedEdgeContradictsApproved(
    edgeId: string | null | undefined,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const trimmedId = edgeId?.trim() ?? '';
    if (!trimmedId || typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(EDGES_ENTITY)) {
        return false;
    }
    try {
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGES_ENTITY, readUser);
        if (!(await edge.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: Graph Edges single PK ID
            return false;
        }
        if ((edge.EdgeType ?? '').trim().toLowerCase() !== CONTRADICTS_EDGE_TYPE_LOWER) {
            return false;
        }
        if (!canRunView(provider) || !provider.EntityByName?.(CONCEPTS_ENTITY)) {
            return true;
        }
        const endpointIds = [edge.SourceRecordID, edge.TargetRecordID]
            .map((id) => id?.trim() ?? '')
            .filter((id) => id.length > 0);
        if (endpointIds.length === 0) {
            return false;
        }
        const inList = endpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[ID] IN (${inList}) AND [Status] = 'Approved'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        return Boolean(res.Success && res.Results && res.Results.length > 0);
    } catch (err: unknown) {
        LogWarning(
            `ResolveCanonProposalScoringInput: failed loading target edge '${trimmedId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
    }
}

/**
 * Resolves authoritative D29 {@link ProposalScoringInput} from stored database/metadata rows
 * (`MJ: Graph Concepts`, `MJ: Graph Edges`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`),
 * falling back to optional caller hints only when a stored record does not yet exist.
 */
export async function ResolveCanonProposalScoringInput(
    params: ResolveProposalScoringInputParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalScoringInput> {
    const readUser = await resolveReadUser(contextUser, provider);
    const payload = parsePayloadObject(params.ProposedPayload);
    const signals = params.ScoringSignals ?? null;

    const conceptFacts = await loadTargetConceptFacts(params.AppliedGraphConceptID, readUser, provider);
    const effectiveConceptTypeId =
        conceptFacts.conceptTypeId ?? readStringField(payload, ['conceptTypeId', 'conceptTypeID']);
    const resolvedConceptTypeName =
        conceptFacts.conceptTypeName ??
        (await resolveConceptTypeNameById(effectiveConceptTypeId, readUser, provider)) ??
        readStringField(payload, ['conceptTypeName', 'conceptType']) ??
        signals?.ConceptTypeName ??
        null;

    const effectiveAuthorityTierId =
        conceptFacts.authorityTierId ?? readStringField(payload, ['authorityTierId', 'authorityTierID']);
    const resolvedAuthorityRank =
        (await resolveAuthorityTierRankById(effectiveAuthorityTierId, readUser, provider)) ??
        signals?.SourceAuthorityTierRank ??
        null;

    const edgeFacts = await resolveConceptEdgeFacts(params.AppliedGraphConceptID, readUser, provider);
    const appliedEdgeContradictsApproved = await resolveAppliedEdgeContradictsApproved(
        params.AppliedGraphEdgeID,
        readUser,
        provider,
    );

    const contradictsApproved =
        params.ProposalType === 'Resolve Graph Contradiction' ||
        edgeFacts?.contradictsApproved === true ||
        appliedEdgeContradictsApproved ||
        signals?.ContradictsApproved === true;

    const supersedesApproved =
        (SUPERSEDING_PROPOSAL_TYPES.has(params.ProposalType) && conceptFacts.status === 'Approved') ||
        signals?.SupersedesApproved === true;

    const dependentCount = edgeFacts?.dependentCount ?? signals?.DependentCount ?? 0;
    const extractionConfidence =
        signals?.ExtractionConfidence ?? readNumericField(payload, ['confidence', 'extractionConfidence']);
    const distinctUserCount =
        params.DistinctUserCount ??
        signals?.DistinctUserCount ??
        (contextUser?.ID ? 1 : 0);
    const evidenceSourceCount = params.EvidenceSourceCount ?? signals?.EvidenceSourceCount ?? 0;

    return {
        ProposalType: params.ProposalType,
        ConceptTypeName: resolvedConceptTypeName,
        DependentCount: dependentCount,
        ContradictsApproved: contradictsApproved,
        SupersedesApproved: supersedesApproved,
        ExternalAudienceGraph: signals?.ExternalAudienceGraph === true,
        SourceTrustCeiling: params.SourceTrustCeiling,
        SourceAuthorityTierRank: resolvedAuthorityRank,
        DistinctUserCount: distinctUserCount,
        CrossModelAgreementCount: signals?.CrossModelAgreementCount ?? 1,
        IsSingleModelOutlier: signals?.IsSingleModelOutlier === true,
        ExtractionConfidence: extractionConfidence,
        EvidenceSourceCount: evidenceSourceCount,
        ReplayWinDelta: params.ReplayWinDelta ?? signals?.ReplayWinDelta ?? null,
        ClassHistoricalAgreementRate: signals?.ClassHistoricalAgreementRate ?? null,
    };
}

/**
 * Re-computes and persists deterministic D29 `ImpactLevel`, `ImpactInputs`, `ConfidenceScore`,
 * and `ConfidenceInputs` on an existing saved proposal inside {@link GRAPH_PROPOSAL_SCORE_STAMP_OPERATION}.
 */
export async function RescoreCanonProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signals?: CanonProposalScoringSignals | null,
): Promise<ProposalImpactAndConfidenceResult> {
    let evidenceSourceCount = signals?.EvidenceSourceCount ?? null;
    if (evidenceSourceCount == null && canRunView(provider) && provider.EntityByName?.('MJ: AI Agent Learning Cycle Proposal Sources')) {
        const readUser = await resolveReadUser(contextUser, provider);
        const srcRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
                Fields: ['ID'],
                ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposal.ID)}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (srcRes.Success && srcRes.Results) {
            evidenceSourceCount = srcRes.Results.length;
        }
    }

    const scoringInput = await ResolveCanonProposalScoringInput(
        {
            ProposalType: proposal.ProposalType,
            SourceTrustCeiling: proposal.SourceTrustCeiling,
            AppliedGraphConceptID: proposal.AppliedGraphConceptID,
            AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
            ProposedPayload: proposal.ProposedPayload,
            EvidenceSourceCount: evidenceSourceCount ?? 0,
            DistinctUserCount: proposal.DistinctUserCount,
            ReplayWinDelta: proposal.ReplayWinDelta,
            ScoringSignals: signals ?? null,
        },
        contextUser,
        provider,
    );

    const scored = StampProposalImpactAndConfidence(proposal, scoringInput);
    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
            targetRecordId: proposal.ID,
        },
        () => proposal.Save(),
    );
    if (!saved) {
        throw new Error(
            `RescoreCanonProposal failed saving score stamps on proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return scored;
}
