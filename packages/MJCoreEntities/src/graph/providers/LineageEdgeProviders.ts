/**
 * @fileoverview Derived lineage graph edge providers and bounded EMA edge-weight helper
 * (Wave 6 / Slice 6.3, MJ 6213 Phase 4).
 *
 * - {@link NoteLineageEdgeProvider}: projects derived `SourcedFrom` / `Mentions` lineage edges
 *   connecting `MJ: AI Agent Notes` to their originating proposals (`OriginProposalID`),
 *   source agent runs (`SourceAIAgentRunID`), and primary scope records (`PrimaryScopeEntityID` +
 *   `PrimaryScopeRecordID`), enforcing `ResolveVisibility` on every endpoint.
 * - {@link ProposalLineageEdgeProvider}: projects derived `Supersedes` / `SourcedFrom` lineage edges
 *   connecting `MJ: AI Agent Learning Cycle Proposals` to superseded proposals
 *   (`SupersedesProposalID`) and applied graph concepts, edges, notes, and skills, enforcing
 *   `ResolveVisibility` on every endpoint.
 * - {@link ComputeBoundedEMAEdgeWeight}: deterministic bounded exponential moving average (EMA)
 *   update for edge weights clamped strictly to `[minWeight, maxWeight]`.
 *
 * @module @memberjunction/core-entities
 */

import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunView,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntityType,
    MJAIAgentNoteEntityType,
} from '../../generated/entities/__mj';
import {
    BaseGraphEdgeProvider,
    BuildSqlInClause,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

const NOTES_ENTITY = 'MJ: AI Agent Notes';
const PROPOSALS_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const SKILLS_ENTITY = 'MJ: AI Skills';

const NOTE_LINEAGE_PROVIDER_NAME = 'NoteLineageEdgeProvider';
const PROPOSAL_LINEAGE_PROVIDER_NAME = 'ProposalLineageEdgeProvider';

const LINEAGE_EDGE_WEIGHT = 0.85; // High-confidence provenance link weight for derived note/proposal lineage
const SUPERSEDES_EDGE_WEIGHT = 0.95; // Direct proposal supersession lineage weight

/** Configuration accepted by {@link NoteLineageEdgeProvider} and {@link ProposalLineageEdgeProvider}. */
export interface LineageEdgeProviderConfig {
    MaxRowsPerStep?: number;
}

/** Parameters for {@link ComputeBoundedEMAEdgeWeight}. */
export interface BoundedEMAEdgeWeightInput {
    /** Existing edge weight prior to this observation. */
    readonly CurrentWeight: number;
    /** New observation signal (typically in `[0, 1]`, e.g., replay win rate or usage hit signal). */
    readonly Observation: number;
    /** Smoothing factor in `(0, 1]` (default `0.2`). */
    readonly Alpha?: number;
    /** Lower bound clamp (default `0.05`). */
    readonly MinWeight?: number;
    /** Upper bound clamp (default `1.0`). */
    readonly MaxWeight?: number;
}

const DEFAULT_EMA_ALPHA = 0.2; // Smooths single-run noise while letting sustained evidence move edge weight
const DEFAULT_MIN_EDGE_WEIGHT = 0.05; // Keeps active edges non-zero so ranking remains strictly positive
const DEFAULT_MAX_EDGE_WEIGHT = 1.0; // Normalized graph edge weight ceiling

/**
 * Pure, deterministic bounded exponential moving average (EMA) weight updater for graph edges.
 * Rejects non-finite inputs and clamps the updated weight strictly to `[MinWeight, MaxWeight]`.
 */
export function ComputeBoundedEMAEdgeWeight(input: BoundedEMAEdgeWeightInput): number {
    const minWeight = input.MinWeight ?? DEFAULT_MIN_EDGE_WEIGHT;
    const maxWeight = input.MaxWeight ?? DEFAULT_MAX_EDGE_WEIGHT;
    const alpha = input.Alpha ?? DEFAULT_EMA_ALPHA;

    if (!Number.isFinite(minWeight) || !Number.isFinite(maxWeight) || minWeight > maxWeight) {
        throw new Error(`Invalid EMA weight bounds: [${minWeight}, ${maxWeight}].`);
    }
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
        throw new Error(`Invalid EMA alpha '${alpha}': expected finite number in (0, 1].`);
    }
    if (!Number.isFinite(input.CurrentWeight) || !Number.isFinite(input.Observation)) {
        throw new Error('ComputeBoundedEMAEdgeWeight requires finite CurrentWeight and Observation.');
    }

    const clampedCurrent = Math.min(maxWeight, Math.max(minWeight, input.CurrentWeight));
    const clampedObs = Math.min(maxWeight, Math.max(minWeight, input.Observation));
    const updated = (1 - alpha) * clampedCurrent + alpha * clampedObs;
    const bounded = Math.min(maxWeight, Math.max(minWeight, updated));
    return Math.round(bounded * 1_000_000) / 1_000_000;
}

type NoteLineageRow = Pick<
    MJAIAgentNoteEntityType,
    'ID' | 'Status' | 'OriginProposalID' | 'SourceAIAgentRunID' | 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID'
>;

type ProposalLineageRow = Pick<
    MJAIAgentLearningCycleProposalEntityType,
    | 'ID'
    | 'Status'
    | 'SupersedesProposalID'
    | 'AppliedGraphConceptID'
    | 'AppliedGraphEdgeID'
    | 'AppliedNoteID'
    | 'AppliedSkillID'
>;

interface CandidateDerivedEdge {
    readonly Key: string;
    readonly EdgeType: string;
    readonly Source: GraphNodeRef;
    readonly Target: GraphNodeRef;
    readonly Weight: number;
    readonly Status: GraphEdgeView['Status'];
    readonly ProviderName: string;
}

async function filterCandidateEdgesByVisibility(
    candidates: readonly CandidateDerivedEdge[],
    ctx: GraphProviderContext<LineageEdgeProviderConfig>,
    caller: string,
): Promise<GraphEdgeView[]> {
    if (candidates.length === 0) {
        return [];
    }
    const refs: VisibilityNodeRef[] = [];
    for (const c of candidates) {
        refs.push({ EntityName: c.Source.EntityName, RecordID: c.Source.RecordID });
        refs.push({ EntityName: c.Target.EntityName, RecordID: c.Target.RecordID });
    }
    const principals = [ctx.User];
    const decisions = await ResolveVisibility(refs, principals, {
        Provider: ctx.Provider,
        Caller: caller,
    });

    const visibleEdges: GraphEdgeView[] = [];
    const seenKeys = new Set<string>();
    for (const c of candidates) {
        if (seenKeys.has(c.Key)) {
            continue;
        }
        const srcKey = FormatVisibilityNodeKey({ EntityName: c.Source.EntityName, RecordID: c.Source.RecordID }, ctx.Provider);
        const tgtKey = FormatVisibilityNodeKey({ EntityName: c.Target.EntityName, RecordID: c.Target.RecordID }, ctx.Provider);
        const srcDecision = decisions.get(srcKey);
        const tgtDecision = decisions.get(tgtKey);
        if (srcDecision?.Outcome !== 'Allowed' || tgtDecision?.Outcome !== 'Allowed') {
            continue;
        }
        seenKeys.add(c.Key);
        visibleEdges.push({
            ID: `derived:${c.ProviderName}:${c.Key}`,
            GraphName: ctx.Graph.Name,
            TypeName: c.EdgeType,
            Source: c.Source,
            Target: c.Target,
            IsDirected: true,
            Weight: c.Weight,
            Description: null,
            Attributes: null,
            Confidence: 1,
            Status: c.Status,
            Origin: 'Derived',
        });
    }
    return visibleEdges;
}

/**
 * Derived edge provider projecting `MJ: AI Agent Notes` provenance lineage (`SourcedFrom`, `Mentions`).
 */
@RegisterClass(BaseGraphEdgeProvider, NOTE_LINEAGE_PROVIDER_NAME)
export class NoteLineageEdgeProvider extends BaseGraphEdgeProvider<LineageEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<LineageEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        const wantSourcedFrom = MatchesEdgeTypeFilter('SourcedFrom', request.EdgeTypes);
        const wantMentions = MatchesEdgeTypeFilter('Mentions', request.EdgeTypes);
        if (request.Nodes.length === 0 || (!wantSourcedFrom && !wantMentions)) {
            return [];
        }

        const noteIds = new UUIDSet();
        const proposalIds = new UUIDSet();
        for (const node of request.Nodes) {
            if (node.EntityName === NOTES_ENTITY) {
                noteIds.Add(node.RecordID);
            } else if (node.EntityName === PROPOSALS_ENTITY) {
                proposalIds.Add(node.RecordID);
            }
        }
        if (noteIds.Size === 0 && proposalIds.Size === 0) {
            return [];
        }

        const predicates: string[] = [];
        if (noteIds.Size > 0) {
            predicates.push(BuildSqlInClause('ID', Array.from(noteIds)));
        }
        if (proposalIds.Size > 0) {
            predicates.push(BuildSqlInClause('OriginProposalID', Array.from(proposalIds)));
        }

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<NoteLineageRow>(
            {
                EntityName: NOTES_ENTITY,
                Fields: [
                    'ID',
                    'Status',
                    'OriginProposalID',
                    'SourceAIAgentRunID',
                    'PrimaryScopeEntityID',
                    'PrimaryScopeRecordID',
                ],
                ExtraFilter: `(${predicates.join(' OR ')}) AND [Status] NOT IN ('Revoked')`,
                MaxRows: ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep),
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (!res.Success) {
            LogError(`${NOTE_LINEAGE_PROVIDER_NAME}: failed querying notes: ${res.ErrorMessage}`);
            return [];
        }

        const notesEntityID = ctx.Provider.EntityByName?.(NOTES_ENTITY)?.ID;
        const proposalsEntityID = ctx.Provider.EntityByName?.(PROPOSALS_ENTITY)?.ID;
        const runsEntityID = ctx.Provider.EntityByName?.(AGENT_RUNS_ENTITY)?.ID;

        const candidates: CandidateDerivedEdge[] = [];
        for (const row of res.Results ?? []) {
            const noteRef: GraphNodeRef = {
                EntityID: notesEntityID,
                EntityName: NOTES_ENTITY,
                RecordID: row.ID,
            };
            const edgeStatus: GraphEdgeView['Status'] = row.Status === 'Active' ? 'Approved' : 'Proposed';

            if (wantSourcedFrom && row.OriginProposalID) {
                const targetRef: GraphNodeRef = {
                    EntityID: proposalsEntityID,
                    EntityName: PROPOSALS_ENTITY,
                    RecordID: row.OriginProposalID,
                };
                candidates.push({
                    Key: `${FormatGraphNodeKey(NOTES_ENTITY, row.ID)}->SourcedFrom->${FormatGraphNodeKey(PROPOSALS_ENTITY, row.OriginProposalID)}`,
                    EdgeType: 'SourcedFrom',
                    Source: noteRef,
                    Target: targetRef,
                    Weight: LINEAGE_EDGE_WEIGHT,
                    Status: edgeStatus,
                    ProviderName: NOTE_LINEAGE_PROVIDER_NAME,
                });
            }

            if (wantSourcedFrom && row.SourceAIAgentRunID) {
                const targetRef: GraphNodeRef = {
                    EntityID: runsEntityID,
                    EntityName: AGENT_RUNS_ENTITY,
                    RecordID: row.SourceAIAgentRunID,
                };
                candidates.push({
                    Key: `${FormatGraphNodeKey(NOTES_ENTITY, row.ID)}->SourcedFrom->${FormatGraphNodeKey(AGENT_RUNS_ENTITY, row.SourceAIAgentRunID)}`,
                    EdgeType: 'SourcedFrom',
                    Source: noteRef,
                    Target: targetRef,
                    Weight: LINEAGE_EDGE_WEIGHT,
                    Status: edgeStatus,
                    ProviderName: NOTE_LINEAGE_PROVIDER_NAME,
                });
            }

            if (wantMentions && row.PrimaryScopeEntityID && row.PrimaryScopeRecordID) {
                const scopeEntity = ctx.Provider.EntityByID?.(row.PrimaryScopeEntityID);
                if (scopeEntity) {
                    const targetRef: GraphNodeRef = {
                        EntityID: scopeEntity.ID,
                        EntityName: scopeEntity.Name,
                        RecordID: row.PrimaryScopeRecordID,
                    };
                    candidates.push({
                        Key: `${FormatGraphNodeKey(NOTES_ENTITY, row.ID)}->Mentions->${FormatGraphNodeKey(scopeEntity.Name, row.PrimaryScopeRecordID)}`,
                        EdgeType: 'Mentions',
                        Source: noteRef,
                        Target: targetRef,
                        Weight: LINEAGE_EDGE_WEIGHT,
                        Status: edgeStatus,
                        ProviderName: NOTE_LINEAGE_PROVIDER_NAME,
                    });
                }
            }
        }

        return filterCandidateEdgesByVisibility(candidates, ctx, NOTE_LINEAGE_PROVIDER_NAME);
    }
}

/**
 * Derived edge provider projecting `MJ: AI Agent Learning Cycle Proposals` lineage
 * (`Supersedes` between proposals and `SourcedFrom` between applied targets and their proposal).
 */
@RegisterClass(BaseGraphEdgeProvider, PROPOSAL_LINEAGE_PROVIDER_NAME)
export class ProposalLineageEdgeProvider extends BaseGraphEdgeProvider<LineageEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<LineageEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        const wantSupersedes = MatchesEdgeTypeFilter('Supersedes', request.EdgeTypes);
        const wantSourcedFrom = MatchesEdgeTypeFilter('SourcedFrom', request.EdgeTypes);
        if (request.Nodes.length === 0 || (!wantSupersedes && !wantSourcedFrom)) {
            return [];
        }

        const proposalIds = new UUIDSet();
        const conceptIds = new UUIDSet();
        const edgeIds = new UUIDSet();
        const noteIds = new UUIDSet();
        const skillIds = new UUIDSet();

        for (const node of request.Nodes) {
            if (node.EntityName === PROPOSALS_ENTITY) proposalIds.Add(node.RecordID);
            else if (node.EntityName === CONCEPTS_ENTITY) conceptIds.Add(node.RecordID);
            else if (node.EntityName === EDGES_ENTITY) edgeIds.Add(node.RecordID);
            else if (node.EntityName === NOTES_ENTITY) noteIds.Add(node.RecordID);
            else if (node.EntityName === SKILLS_ENTITY) skillIds.Add(node.RecordID);
        }

        const predicates: string[] = [];
        if (proposalIds.Size > 0) {
            predicates.push(BuildSqlInClause('ID', Array.from(proposalIds)));
            predicates.push(BuildSqlInClause('SupersedesProposalID', Array.from(proposalIds)));
        }
        if (conceptIds.Size > 0) predicates.push(BuildSqlInClause('AppliedGraphConceptID', Array.from(conceptIds)));
        if (edgeIds.Size > 0) predicates.push(BuildSqlInClause('AppliedGraphEdgeID', Array.from(edgeIds)));
        if (noteIds.Size > 0) predicates.push(BuildSqlInClause('AppliedNoteID', Array.from(noteIds)));
        if (skillIds.Size > 0) predicates.push(BuildSqlInClause('AppliedSkillID', Array.from(skillIds)));

        if (predicates.length === 0) {
            return [];
        }

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<ProposalLineageRow>(
            {
                EntityName: PROPOSALS_ENTITY,
                Fields: [
                    'ID',
                    'Status',
                    'SupersedesProposalID',
                    'AppliedGraphConceptID',
                    'AppliedGraphEdgeID',
                    'AppliedNoteID',
                    'AppliedSkillID',
                ],
                ExtraFilter: predicates.join(' OR '),
                MaxRows: ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep),
                ResultType: 'simple',
            },
            ctx.User,
        );
        if (!res.Success) {
            LogError(`${PROPOSAL_LINEAGE_PROVIDER_NAME}: failed querying proposals: ${res.ErrorMessage}`);
            return [];
        }

        const proposalsEntityID = ctx.Provider.EntityByName?.(PROPOSALS_ENTITY)?.ID;
        const conceptsEntityID = ctx.Provider.EntityByName?.(CONCEPTS_ENTITY)?.ID;
        const edgesEntityID = ctx.Provider.EntityByName?.(EDGES_ENTITY)?.ID;
        const notesEntityID = ctx.Provider.EntityByName?.(NOTES_ENTITY)?.ID;
        const skillsEntityID = ctx.Provider.EntityByName?.(SKILLS_ENTITY)?.ID;

        const seenRows = new UUIDMap<ProposalLineageRow>();
        for (const row of res.Results ?? []) {
            seenRows.Set(row.ID, row);
        }

        const candidates: CandidateDerivedEdge[] = [];
        for (const row of seenRows.Values()) {
            const propRef: GraphNodeRef = {
                EntityID: proposalsEntityID,
                EntityName: PROPOSALS_ENTITY,
                RecordID: row.ID,
            };
            const edgeStatus: GraphEdgeView['Status'] =
                row.Status === 'Applied' || row.Status === 'Approved' ? 'Approved' : 'Proposed';

            if (wantSupersedes && row.SupersedesProposalID && !UUIDsEqual(row.ID, row.SupersedesProposalID)) {
                const priorRef: GraphNodeRef = {
                    EntityID: proposalsEntityID,
                    EntityName: PROPOSALS_ENTITY,
                    RecordID: row.SupersedesProposalID,
                };
                candidates.push({
                    Key: `${FormatGraphNodeKey(PROPOSALS_ENTITY, row.ID)}->Supersedes->${FormatGraphNodeKey(PROPOSALS_ENTITY, row.SupersedesProposalID)}`,
                    EdgeType: 'Supersedes',
                    Source: propRef,
                    Target: priorRef,
                    Weight: SUPERSEDES_EDGE_WEIGHT,
                    Status: edgeStatus,
                    ProviderName: PROPOSAL_LINEAGE_PROVIDER_NAME,
                });
            }

            if (wantSourcedFrom) {
                const appliedTargets: Array<{ entityName: string; entityId?: string; recordId: string | null }> = [
                    { entityName: CONCEPTS_ENTITY, entityId: conceptsEntityID, recordId: row.AppliedGraphConceptID },
                    { entityName: EDGES_ENTITY, entityId: edgesEntityID, recordId: row.AppliedGraphEdgeID },
                    { entityName: NOTES_ENTITY, entityId: notesEntityID, recordId: row.AppliedNoteID },
                    { entityName: SKILLS_ENTITY, entityId: skillsEntityID, recordId: row.AppliedSkillID },
                ];
                for (const target of appliedTargets) {
                    if (!target.recordId) continue;
                    const srcRef: GraphNodeRef = {
                        EntityID: target.entityId,
                        EntityName: target.entityName,
                        RecordID: target.recordId,
                    };
                    candidates.push({
                        Key: `${FormatGraphNodeKey(target.entityName, target.recordId)}->SourcedFrom->${FormatGraphNodeKey(PROPOSALS_ENTITY, row.ID)}`,
                        EdgeType: 'SourcedFrom',
                        Source: srcRef,
                        Target: propRef,
                        Weight: LINEAGE_EDGE_WEIGHT,
                        Status: edgeStatus,
                        ProviderName: PROPOSAL_LINEAGE_PROVIDER_NAME,
                    });
                }
            }
        }

        return filterCandidateEdgesByVisibility(candidates, ctx, PROPOSAL_LINEAGE_PROVIDER_NAME);
    }
}

/** Tree-shaking anchor registering {@link NoteLineageEdgeProvider} and {@link ProposalLineageEdgeProvider}. */
export function LoadLineageGraphEdgeProviders(): void {
    void NoteLineageEdgeProvider;
    void ProposalLineageEdgeProvider;
}
