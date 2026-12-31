/**
 * @fileoverview Core {@link BaseVisibilityRule} implementations registered in `@memberjunction/core-entities`
 * for {@link ResolveVisibility} (U3 / D6):
 * - `MJ: Artifacts` (MJ 6970 delegated document permissions + shares + collections via {@link ArtifactPermissionEngine})
 * - `MJ: Graph Concepts` (`SourcedFrom` provenance chain + D31 `PublishNonHumanApprovals` + audience shared-source intersection)
 * - `MJ: AI Agents` (`IsRestricted` + `MJ: AI Agent Permissions` via {@link FilterViewableAIAgentIds})
 * - `MJ: AI Skills` (`MJ: AI Skill Permissions` via {@link FilterViewableAISkillIds})
 * - `MJ: Queries` (`QueryInfo.UserCanRun` via `QueryEngine` / metadata)
 *
 * @module @memberjunction/core-entities
 */

import {
    AgentExecutionContext,
    BaseVisibilityRule,
    CompositeKey,
    type IMetadataProvider,
    LogError,
    WellKnownUserSource,
    type IRunViewProvider,
    type RunViewResult,
    type UserInfo,
    type VisibilityNodeRef,
    type VisibilityRuleContext,
    type VisibilityRuleInput,
    type VisibilityRuleOutcome,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJGraphConceptEntityType, MJGraphEdgeEntityType } from '../../generated/entities/__mj';
import { ArtifactPermissionEngine } from '../../custom/ArtifactPermissionDelegate';
import { BuildSqlInClause } from '../BaseGraphEdgeProvider';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from '../CanonProposalOverrule';
import { GraphEngine } from '../GraphEngine';
import {
    FilterViewableAIAgentIds,
    FilterViewableAISkillIds,
    type AIAgentAccessRow,
    type AISkillAccessRow,
} from './AIAccessHelpers';

const ARTIFACTS_ENTITY = 'MJ: Artifacts';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const AI_AGENTS_ENTITY = 'MJ: AI Agents';
const AI_SKILLS_ENTITY = 'MJ: AI Skills';
const QUERIES_ENTITY = 'MJ: Queries';
const SOURCED_FROM_EDGE_TYPE = 'SourcedFrom';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const VISIBILITY_PROVENANCE_PAGE_SIZE = 5000;
const VISIBILITY_ID_BATCH_SIZE = 500; // Bounds SQL IN (...) parameter counts per visibility query batch
const MAX_VISIBILITY_PROVENANCE_ROWS = 100000; // Hard safety ceiling across all pages (Findings 386 & 402)
const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
const PROPOSAL_SOURCE_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
/** Reason surfaced on {@link VisibilityDecision.Reason} when a visibility read exceeds the 100k row ceiling (D38 / Finding 402). */
export const VISIBILITY_PROVENANCE_ROW_LIMIT_REASON =
    `Visibility provenance read exceeded the ${MAX_VISIBILITY_PROVENANCE_ROWS.toLocaleString('en-US')}-row safety ceiling (D38); failing closed.`;

type WithID = { ID: string };
type ConceptVisibilityRow = WithID &
    Pick<MJGraphConceptEntityType, 'GraphID' | 'Status' | 'Origin' | 'ApprovalMode'>;
type SourcedFromEdgeRow = WithID &
    Pick<MJGraphEdgeEntityType, 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>;

interface ConceptSourceRefs {
    Refs: VisibilityNodeRef[];
    Unresolved: number;
}

function isRunViewProvider(provider: VisibilityRuleContext['Provider']): provider is VisibilityRuleContext['Provider'] & IRunViewProvider {
    return 'RunView' in provider && typeof provider.RunView === 'function';
}

/**
 * Delegated document & share visibility rule for `MJ: Artifacts` (MJ 6970 / D6).
 * Evaluates {@link ArtifactPermissionEngine.FilterReadableArtifactIDsBatch} across every principal
 * in the audience so artifacts delegated to a host record (`DelegateEntityID` / `DelegateRecordID`)
 * are visible only when every principal can read that host record.
 */
@RegisterClass(BaseVisibilityRule, ARTIFACTS_ENTITY)
export class ArtifactVisibilityRule extends BaseVisibilityRule {
    public override get DecidingStep() {
        return 'DelegatedDocument' as const;
    }

    public override get HandlesBaseRowSecurity(): boolean {
        return true;
    }

    public override get EnforcedByRunView(): boolean {
        return true;
    }

    public async Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        if (nodes.length === 0) {
            return out;
        }
        const ids = Array.from(new Set(nodes.map((n) => n.CanonicalRecordID)));
        const perPrincipal = await Promise.all(
            ctx.Principals.map((principal) =>
                ArtifactPermissionEngine.Instance.FilterReadableArtifactIDsBatch(ctx.Provider, ids, principal),
            ),
        );

        for (const node of nodes) {
            const firstPerm = perPrincipal[0].PermissionsByArtifactID.get(node.CanonicalRecordID);
            if (!firstPerm?.CanRead) {
                out.set(node.Key, {
                    Outcome: 'Hidden',
                    DecidingStep: 'DelegatedDocument',
                    Reason: firstPerm?.Reason ?? 'Artifact access denied',
                });
                continue;
            }
            let audienceDenied = false;
            for (let i = 1; i < perPrincipal.length; i++) {
                const otherPerm = perPrincipal[i].PermissionsByArtifactID.get(node.CanonicalRecordID);
                if (!otherPerm?.CanRead) {
                    audienceDenied = true;
                    break;
                }
            }
            out.set(
                node.Key,
                audienceDenied
                    ? { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection', Reason: 'Artifact not readable by all audience readers' }
                    : { Outcome: 'Allowed', DecidingStep: 'Allowed' },
            );
        }
        return out;
    }
}

/**
 * Unified provenance & D31 visibility rule for `MJ: Graph Concepts` (U3 / D6 / D7 / D31).
 *
 * Rules:
 * - `Approved` in an active Canon graph:
 *   - If `ApprovalMode === 'Policy' || ApprovalMode === 'AI Reviewer'` and `graph.PublishNonHumanApprovals !== true` (D31):
 *     stays bound to its sources' permissions unless every principal holds `Approve` on the graph (D43).
 *     If no sources remain, hidden from non-approvers (D43).
 *   - Otherwise (`ApprovalMode === 'Person'` or legacy pre-D42 approved concept, or `PublishNonHumanApprovals === true`): `'Allowed'`.
 * - `Provisional` in an active Canon graph with `ApprovalMode === 'Person'` and zero `SourcedFrom` edges
 *   materialized from an unbacked `Taxonomy Import` proposal (D28 / D61 Q4): `'Allowed'`
 *   (if `SourcedFrom` edges exist, or if sources were retracted/backed, source permissions / fail-closed rules govern).
 * - `Declared` with no recorded `SourcedFrom` edges: `'Allowed'`.
 * - `Inferred` with no recorded `SourcedFrom` edges: `'Hidden'`.
 * - Otherwise, evaluates all `SourcedFrom` target nodes via `ctx.ResolveSubNodes` across the FULL audience
 *   `ctx.Principals` (shared-source intersection):
 *   - Every source `'Allowed'` -> `'Allowed'`;
 *   - At least one source `'Allowed'` or `'Redacted'` (and not all `'Allowed'`) -> `'Redacted'`;
 *   - Zero sources visible to all principals -> `'Hidden'`.
 */
@RegisterClass(BaseVisibilityRule, GRAPH_CONCEPTS_ENTITY)
export class GraphConceptVisibilityRule extends BaseVisibilityRule {
    public override get DecidingStep() {
        return 'DerivedContent' as const;
    }

    public override get EnforcedByRunView(): boolean {
        return true;
    }

    public async Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        if (nodes.length === 0) {
            return out;
        }
        const ids = Array.from(new Set(nodes.map((n) => n.CanonicalRecordID)));
        const conceptEntity = ctx.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
        if (!conceptEntity) {
            return out;
        }

        // Read concept metadata and SourcedFrom edges as EVERY principal (intersection).
        const perPrincipalConcepts = await Promise.all(
            ctx.Principals.map((p) =>
                readRuleRowsByIdChunks<ConceptVisibilityRow>(
                    ctx,
                    p,
                    GRAPH_CONCEPTS_ENTITY,
                    ['ID', 'GraphID', 'Status', 'Origin', 'ApprovalMode'],
                    'ID',
                    ids,
                ),
            ),
        );
        if (perPrincipalConcepts.some((r) => r.Rows === null)) {
            if (perPrincipalConcepts.some((r) => r.LimitExceeded)) {
                markRemainingHiddenForRowLimit(nodes, out);
            }
            return out;
        }

        const firstConceptMap = IndexByUUID(perPrincipalConcepts[0].Rows ?? []);
        const otherPrincipalConceptSets = perPrincipalConcepts.slice(1).map((r) => new UUIDSet((r.Rows ?? []).map((row) => row.ID)));
        const survivingConceptIds: string[] = [];
        for (const node of nodes) {
            const firstRow = firstConceptMap.Get(node.CanonicalRecordID);
            if (!firstRow) {
                out.set(node.Key, { Outcome: 'Hidden', DecidingStep: 'RowLevelSecurity', Reason: 'Concept row not readable' });
                continue;
            }
            const visibleToAll = otherPrincipalConceptSets.every((set) => set.Has(node.CanonicalRecordID));
            if (!visibleToAll) {
                out.set(node.Key, { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection', Reason: 'Concept not readable by all audience readers' });
                continue;
            }
            survivingConceptIds.push(node.CanonicalRecordID);
        }

        if (survivingConceptIds.length === 0) {
            return out;
        }

        // Fast-path D38 optimization: resolve Canon graph flags for Approved concepts FIRST so
        // Approved concepts in an active Canon graph with human approval (or PublishNonHumanApprovals=true)
        // settle immediately as Allowed WITHOUT scanning MJ: Graph Edges for SourcedFrom rows.
        const approvedGraphIds = new UUIDSet();
        for (const id of survivingConceptIds) {
            const c = firstConceptMap.Get(id);
            if (c?.Status === 'Approved' && c.GraphID) {
                approvedGraphIds.Add(c.GraphID);
            }
        }
        const approvedGraphResult = approvedGraphIds.Size > 0
            ? await loadGraphCanonFlags(Array.from(approvedGraphIds), ctx)
            : { Flags: new UUIDMap<GraphCanonFlags>(), LimitExceeded: false };
        if (approvedGraphResult.LimitExceeded) {
            markRemainingHiddenForRowLimit(nodes, out);
            return out;
        }
        const liveGraphInfo = approvedGraphResult.Flags;

        const conceptIdsNeedingSources: string[] = [];
        for (const node of nodes) {
            if (out.has(node.Key)) {
                continue;
            }
            const concept = firstConceptMap.Get(node.CanonicalRecordID);
            if (!concept) {
                continue;
            }
            if (concept.Status === 'Approved') {
                const graphFlags = liveGraphInfo.Get(concept.GraphID);
                if (graphFlags?.IsActiveCanon) {
                    const isNonHumanApproval = concept.ApprovalMode === 'Policy' || concept.ApprovalMode === 'AI Reviewer';
                    if (!isNonHumanApproval || graphFlags.PublishNonHumanApprovals) {
                        out.set(node.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
                        continue;
                    }
                }
            }
            conceptIdsNeedingSources.push(node.CanonicalRecordID);
        }
        if (conceptIdsNeedingSources.length === 0) {
            return out;
        }

        // Load SourcedFrom edges across principals only for concepts whose visibility depends on sources.
        // Resolve ALL matching SourcedFrom EdgeTypeIDs (global + graph-scoped) strictly for ctx.Provider.
        const sourcedFromIds = await resolveSourcedFromEdgeTypeIds(ctx);
        const sourcedFromEdgeFilter =
            sourcedFromIds.length > 0
                ? BuildSqlInClause('EdgeTypeID', sourcedFromIds)
                : `[EdgeType] = '${SOURCED_FROM_EDGE_TYPE}'`;
        const sourcedFromPredicate = `[SourceEntityID] = '${EscapeSQLString(conceptEntity.ID)}' AND ${sourcedFromEdgeFilter}`;
        const perPrincipalEdges = await Promise.all(
            ctx.Principals.map((p) =>
                readRuleRowsByIdChunks<SourcedFromEdgeRow>(
                    ctx,
                    p,
                    'MJ: Graph Edges',
                    ['ID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
                    'SourceRecordID',
                    conceptIdsNeedingSources,
                    sourcedFromPredicate,
                ),
            ),
        );
        if (perPrincipalEdges.some((r) => r.Rows === null)) {
            if (perPrincipalEdges.some((r) => r.LimitExceeded)) {
                markRemainingHiddenForRowLimit(nodes, out);
            }
            return out;
        }

        // Union of source edges seen by any principal so no principal can miss a private source edge
        // that proves the concept was derived from hidden content.
        const sourcesByConcept = new UUIDMap<ConceptSourceRefs>();
        const seenEdgeKeys = new Set<string>();
        for (const edgeResult of perPrincipalEdges) {
            for (const row of edgeResult.Rows ?? []) {
                const edgeKey = `${NormalizeUUID(row.SourceRecordID)}|${NormalizeUUID(row.TargetEntityID)}|${NormalizeUUID(row.TargetRecordID)}`;
                if (seenEdgeKeys.has(edgeKey)) {
                    continue;
                }
                seenEdgeKeys.add(edgeKey);
                const bucket = sourcesByConcept.Get(row.SourceRecordID) ?? { Refs: [], Unresolved: 0 };
                const targetEntity = ctx.Provider.EntityByID(row.TargetEntityID);
                if (targetEntity) {
                    bucket.Refs.push({ EntityName: targetEntity.Name, EntityID: targetEntity.ID, RecordID: row.TargetRecordID });
                } else {
                    bucket.Unresolved++;
                }
                sourcesByConcept.Set(row.SourceRecordID, bucket);
            }
        }

        // Zero-overhead gate (1333): collect ONLY Provisional candidates that match
        // ApprovalMode='Person' + Origin='Inferred' with 0 SourcedFrom edges, so backed/Policy/non-Provisional
        // concepts pay ZERO extra queries (no MJ: Graphs probe or system-user ledger lookup).
        const zeroSourceProvisionalCandidates: ConceptVisibilityRow[] = [];
        const provisionalGraphFlagIds = new UUIDSet();
        for (const id of conceptIdsNeedingSources) {
            const c = firstConceptMap.Get(id);
            if (!c || !c.GraphID) {
                continue;
            }
            if (c.Status === 'Provisional' && c.ApprovalMode === 'Person' && c.Origin === 'Inferred') {
                const sources = sourcesByConcept.Get(id);
                if (!sources || sources.Refs.length + sources.Unresolved === 0) {
                    zeroSourceProvisionalCandidates.push(c);
                    if (!liveGraphInfo.Has(c.GraphID)) {
                        provisionalGraphFlagIds.Add(c.GraphID);
                    }
                }
            }
        }
        const extraGraphIds = Array.from(provisionalGraphFlagIds);
        if (extraGraphIds.length > 0) {
            const extraGraphResult = await loadGraphCanonFlags(extraGraphIds, ctx);
            if (extraGraphResult.LimitExceeded) {
                markRemainingHiddenForRowLimit(nodes, out);
                return out;
            }
            for (const [gid, flags] of extraGraphResult.Flags) {
                liveGraphInfo.Set(gid, flags);
            }
        }

        // H5 / D28 / Q4: Only zero-source Person-approved Provisional Inferred Canon concepts whose
        // materialized ledger row is an unbacked Taxonomy Import qualify for Allowed visibility; retracted-source
        // ProcessDocumentation / Agent Note concepts with 0 remaining sources stay fail-closed Hidden.
        const provisionalPersonZeroSourceIds = zeroSourceProvisionalCandidates
            .filter((c) => liveGraphInfo.Get(c.GraphID)?.IsActiveCanon === true)
            .map((c) => c.ID);
        const unbackedTaxonomyProvisionalResult =
            provisionalPersonZeroSourceIds.length > 0
                ? await resolveUnbackedTaxonomyProvisionalConceptIds(provisionalPersonZeroSourceIds, ctx)
                : { ConceptIDs: new UUIDSet(), LimitExceeded: false };
        if (unbackedTaxonomyProvisionalResult.LimitExceeded) {
            markRemainingHiddenForRowLimit(nodes, out);
            return out;
        }
        const unbackedTaxonomyProvisionalIds = unbackedTaxonomyProvisionalResult.ConceptIDs;

        // Collect all source refs for concepts that actually need source checking.
        const approverCache = new Map<string, boolean>();
        const needsSourceCheck: Array<{ Node: VisibilityRuleInput; Concept: ConceptVisibilityRow; Sources: ConceptSourceRefs; NonHumanUnpublished: boolean }> = [];
        const allSourceRefs: VisibilityNodeRef[] = [];

        for (const node of nodes) {
            if (out.has(node.Key)) {
                continue;
            }
            const concept = firstConceptMap.Get(node.CanonicalRecordID);
            if (!concept) {
                continue;
            }
            const sources = sourcesByConcept.Get(concept.ID) ?? { Refs: [], Unresolved: 0 };
            const graphFlags = liveGraphInfo.Get(concept.GraphID);
            const isCanon = graphFlags?.IsActiveCanon === true;

            if (concept.Status === 'Approved' && isCanon) {
                const isNonHumanApproval = concept.ApprovalMode === 'Policy' || concept.ApprovalMode === 'AI Reviewer';
                if (!isNonHumanApproval || graphFlags.PublishNonHumanApprovals) {
                    out.set(node.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
                    continue;
                }
                // D31 & D43: non-human approval with PublishNonHumanApprovals=false stays bound to sources
                // unless every principal holds Approve on the graph (or global Graph: Approve Edges).
                const allApprove = await allPrincipalsApproveGraph(concept.GraphID, ctx, approverCache);
                if (allApprove) {
                    out.set(node.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
                    continue;
                }
                needsSourceCheck.push({ Node: node, Concept: concept, Sources: sources, NonHumanUnpublished: true });
                allSourceRefs.push(...sources.Refs);
                continue;
            }

            const total = sources.Refs.length + sources.Unresolved;
            if (total === 0) {
                const unbackedTaxonomyProvisional =
                    concept.Status === 'Provisional' &&
                    isCanon &&
                    concept.ApprovalMode === 'Person' &&
                    unbackedTaxonomyProvisionalIds.Has(concept.ID);
                out.set(
                    node.Key,
                    concept.Origin === 'Inferred' && !unbackedTaxonomyProvisional
                        ? { Outcome: 'Hidden', DecidingStep: 'DerivedContent', Reason: 'Inferred concept has no verifiable sources' }
                        : { Outcome: 'Allowed', DecidingStep: 'Allowed' },
                );
                continue;
            }
            needsSourceCheck.push({ Node: node, Concept: concept, Sources: sources, NonHumanUnpublished: false });
            allSourceRefs.push(...sources.Refs);
        }

        if (needsSourceCheck.length === 0) {
            return out;
        }

        const sourceDecisions = allSourceRefs.length > 0 ? await ctx.ResolveSubNodes(allSourceRefs) : new Map();

        for (const entry of needsSourceCheck) {
            const total = entry.Sources.Refs.length + entry.Sources.Unresolved;
            if (total === 0) {
                // D43: non-human unpublished approved concept with 0 remaining sources is hidden from non-approvers.
                out.set(entry.Node.Key, {
                    Outcome: 'Hidden',
                    DecidingStep: 'DerivedContent',
                    Reason: entry.NonHumanUnpublished
                        ? 'Non-human approved concept has no remaining sources while PublishNonHumanApprovals is off'
                        : 'Concept has no verifiable sources',
                });
                continue;
            }

            let allowedCount = 0;
            let redactedCount = 0;
            let hadDelegatedDeny = false;
            let hadAudienceDeny = false;

            for (const ref of entry.Sources.Refs) {
                const dec = sourceDecisions.get(ctx.NodeKey(ref));
                if (dec?.Outcome === 'Allowed') {
                    allowedCount++;
                } else if (dec?.Outcome === 'Redacted') {
                    redactedCount++;
                } else {
                    if (dec?.DecidingStep === 'DelegatedDocument') hadDelegatedDeny = true;
                    if (dec?.DecidingStep === 'AudienceIntersection') hadAudienceDeny = true;
                }
            }

            if (allowedCount === total) {
                out.set(entry.Node.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
            } else if (allowedCount + redactedCount > 0) {
                out.set(entry.Node.Key, {
                    Outcome: 'Redacted',
                    DecidingStep: hadAudienceDeny ? 'AudienceIntersection' : hadDelegatedDeny ? 'DelegatedDocument' : 'DerivedContent',
                    Reason: 'Only a subset of concept sources is visible to all readers',
                });
            } else {
                out.set(entry.Node.Key, {
                    Outcome: 'Hidden',
                    DecidingStep: hadAudienceDeny ? 'AudienceIntersection' : hadDelegatedDeny ? 'DelegatedDocument' : 'DerivedContent',
                    Reason: 'No concept source is visible to all readers',
                });
            }
        }
        return out;
    }
}

/**
 * Visibility rule for `MJ: AI Agents` (Finding 231 / 308 / 341).
 */
@RegisterClass(BaseVisibilityRule, AI_AGENTS_ENTITY)
export class AIAgentVisibilityRule extends BaseVisibilityRule {
    public async Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        if (nodes.length === 0 || !isRunViewProvider(ctx.Provider)) {
            return out;
        }
        const ids = Array.from(new Set(nodes.map((n) => n.CanonicalRecordID)));
        const perPrincipalReads = await Promise.all(
            ctx.Principals.map((principal) =>
                readRuleRowsByIdChunks<AIAgentAccessRow>(
                    ctx,
                    principal,
                    AI_AGENTS_ENTITY,
                    ['ID', 'OwnerUserID', 'BaseAgentID', 'IsRestricted'],
                    'ID',
                    ids,
                ),
            ),
        );
        if (perPrincipalReads.some((r) => r.Rows === null)) {
            if (perPrincipalReads.some((r) => r.LimitExceeded)) {
                markRemainingHiddenForRowLimit(nodes, out);
            }
            return out;
        }
        const perPrincipalViewable = await Promise.all(
            ctx.Principals.map((principal, idx) =>
                FilterViewableAIAgentIds(
                    perPrincipalReads[idx].Rows ?? [],
                    principal,
                    ctx.Provider as VisibilityRuleContext['Provider'] & IRunViewProvider,
                ),
            ),
        );
        for (const node of nodes) {
            const firstOk = perPrincipalViewable[0].Has(node.CanonicalRecordID);
            if (!firstOk) {
                out.set(node.Key, { Outcome: 'Hidden', DecidingStep: 'RecordPermission', Reason: 'AI Agent view permission denied' });
                continue;
            }
            const allOk = perPrincipalViewable.slice(1).every((set) => set.Has(node.CanonicalRecordID));
            out.set(
                node.Key,
                allOk
                    ? { Outcome: 'Allowed', DecidingStep: 'Allowed' }
                    : { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection', Reason: 'AI Agent not viewable by all audience readers' },
            );
        }
        return out;
    }
}

/**
 * Visibility rule for `MJ: AI Skills` (Finding 231 / 308 / 341).
 */
@RegisterClass(BaseVisibilityRule, AI_SKILLS_ENTITY)
export class AISkillVisibilityRule extends BaseVisibilityRule {
    public async Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        if (nodes.length === 0 || !isRunViewProvider(ctx.Provider)) {
            return out;
        }
        const ids = Array.from(new Set(nodes.map((n) => n.CanonicalRecordID)));
        const perPrincipalReads = await Promise.all(
            ctx.Principals.map((principal) =>
                readRuleRowsByIdChunks<AISkillAccessRow>(
                    ctx,
                    principal,
                    AI_SKILLS_ENTITY,
                    ['ID', 'CreatedByUserID'],
                    'ID',
                    ids,
                ),
            ),
        );
        if (perPrincipalReads.some((r) => r.Rows === null)) {
            if (perPrincipalReads.some((r) => r.LimitExceeded)) {
                markRemainingHiddenForRowLimit(nodes, out);
            }
            return out;
        }
        const perPrincipalViewable = await Promise.all(
            ctx.Principals.map((principal, idx) =>
                FilterViewableAISkillIds(
                    perPrincipalReads[idx].Rows ?? [],
                    principal,
                    ctx.Provider as VisibilityRuleContext['Provider'] & IRunViewProvider,
                ),
            ),
        );
        for (const node of nodes) {
            const firstOk = perPrincipalViewable[0].Has(node.CanonicalRecordID);
            if (!firstOk) {
                out.set(node.Key, { Outcome: 'Hidden', DecidingStep: 'RecordPermission', Reason: 'AI Skill view permission denied' });
                continue;
            }
            const allOk = perPrincipalViewable.slice(1).every((set) => set.Has(node.CanonicalRecordID));
            out.set(
                node.Key,
                allOk
                    ? { Outcome: 'Allowed', DecidingStep: 'Allowed' }
                    : { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection', Reason: 'AI Skill not viewable by all audience readers' },
            );
        }
        return out;
    }
}

/**
 * Visibility rule for `MJ: Queries`: enforces `QueryInfo.UserCanRun` when query metadata is present.
 */
@RegisterClass(BaseVisibilityRule, QUERIES_ENTITY)
export class QueryVisibilityRule extends BaseVisibilityRule {
    public async Evaluate(
        nodes: readonly VisibilityRuleInput[],
        ctx: VisibilityRuleContext,
    ): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        const queries = ctx.Provider.Queries ?? [];
        const queryById = IndexByUUID(queries);
        for (const node of nodes) {
            const q = queryById.Get(node.CanonicalRecordID);
            if (!q) {
                // If metadata has no QueryInfo entry (e.g. opt-in query metadata not loaded), defer to entity RLS
                out.set(node.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
                continue;
            }
            const firstOk = q.UserCanRun(ctx.Principals[0]);
            if (!firstOk) {
                out.set(node.Key, { Outcome: 'Hidden', DecidingStep: 'RecordPermission', Reason: 'Query permission denied' });
                continue;
            }
            const allOk = ctx.Principals.slice(1).every((p) => q.UserCanRun(p));
            out.set(
                node.Key,
                allOk
                    ? { Outcome: 'Allowed', DecidingStep: 'Allowed' }
                    : { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection', Reason: 'Query not permitted for all audience readers' },
            );
        }
        return out;
    }
}

interface GraphCanonFlags {
    readonly IsActiveCanon: boolean;
    readonly PublishNonHumanApprovals: boolean;
}

interface GraphFlagRow {
    ID: string;
    Status: string | null;
    GraphTypeID: string | null;
    PublishNonHumanApprovals: boolean | number | null;
}

interface GraphTypeFlagRow {
    ID: string;
    IsCanon: boolean | number | null;
}

interface RuleRowReadResult<T> {
    readonly Rows: T[] | null;
    readonly LimitExceeded: boolean;
}

function markRemainingHiddenForRowLimit(
    nodes: readonly VisibilityRuleInput[],
    out: Map<string, VisibilityRuleOutcome>,
): void {
    for (const node of nodes) {
        if (!out.has(node.Key)) {
            out.set(node.Key, {
                Outcome: 'Hidden',
                DecidingStep: 'Error',
                Reason: VISIBILITY_PROVENANCE_ROW_LIMIT_REASON,
            });
        }
    }
}

function populateFlagsFromGraphEngine(
    graphIds: readonly string[],
    provider: IMetadataProvider,
    out: UUIDMap<GraphCanonFlags>,
): void {
    if (!GraphEngine.Instance.Loaded || GraphEngine.Instance.ProviderToUse !== provider) {
        return;
    }
    const graphsById = IndexByUUID(GraphEngine.Instance.Graphs);
    const graphTypesById = IndexByUUID(GraphEngine.Instance.GraphTypes);
    for (const gid of graphIds) {
        const graph = graphsById.Get(gid);
        if (!graph) {
            continue;
        }
        const graphType = graphTypesById.Get(graph.GraphTypeID);
        out.Set(gid, {
            IsActiveCanon: graph.Status === 'Active' && graphType?.IsCanon === true,
            PublishNonHumanApprovals: graph.PublishNonHumanApprovals === true,
        });
    }
}

async function loadGraphCanonFlags(
    graphIds: readonly string[],
    ctx: VisibilityRuleContext,
): Promise<{ Flags: UUIDMap<GraphCanonFlags>; LimitExceeded: boolean }> {
    const out = new UUIDMap<GraphCanonFlags>();
    if (graphIds.length === 0) {
        return { Flags: out, LimitExceeded: false };
    }
    if (!ctx.Provider.EntityByName('MJ: Graphs') || !ctx.Provider.EntityByName('MJ: Graph Types') || !isRunViewProvider(ctx.Provider)) {
        populateFlagsFromGraphEngine(graphIds, ctx.Provider, out);
        return { Flags: out, LimitExceeded: false };
    }
    let systemUser: UserInfo | null = null;
    try {
        systemUser = (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? null;
    } catch (err: unknown) {
        LogError(`CoreVisibilityRules: failed resolving system user for graph flag lookup: ${err instanceof Error ? err.message : String(err)}`);
    }
    const readUser = systemUser ?? ctx.Principals[0];
    if (!readUser) {
        populateFlagsFromGraphEngine(graphIds, ctx.Provider, out);
        return { Flags: out, LimitExceeded: false };
    }
    const readFlagRows = () =>
        Promise.all([
            readRuleRows<GraphFlagRow>(
                ctx,
                readUser,
                'MJ: Graphs',
                ['ID', 'Status', 'GraphTypeID', 'PublishNonHumanApprovals'],
                BuildSqlInClause('ID', graphIds),
            ),
            readRuleRows<GraphTypeFlagRow>(ctx, readUser, 'MJ: Graph Types', ['ID', 'IsCanon'], ''),
        ]);
    // The system-user read is internal bookkeeping for concepts the principals could already read, so it must
    // not be judged as the running agent acting for the system user: the Personal Graph binding guard would
    // refuse it even when the graph's owner authorized the agent. Reads made as a principal stay in the agent context.
    const [graphRes, typeRes] = await (systemUser
        ? AgentExecutionContext.Instance.RunWithoutAgent(readFlagRows)
        : readFlagRows());
    if (graphRes.LimitExceeded || typeRes.LimitExceeded) {
        return { Flags: out, LimitExceeded: true };
    }
    if (!graphRes.Rows || !typeRes.Rows) {
        LogError('CoreVisibilityRules: failed reading MJ: Graphs or MJ: Graph Types for graph Canon flags.');
        populateFlagsFromGraphEngine(graphIds, ctx.Provider, out);
        return { Flags: out, LimitExceeded: false };
    }
    const canonTypeIds = new UUIDSet(typeRes.Rows.filter((t) => Boolean(t.IsCanon)).map((t) => t.ID));
    for (const row of graphRes.Rows) {
        if (!row.ID) {
            continue;
        }
        out.Set(row.ID, {
            IsActiveCanon: row.Status === 'Active' && row.GraphTypeID != null && canonTypeIds.Has(row.GraphTypeID),
            PublishNonHumanApprovals: Boolean(row.PublishNonHumanApprovals),
        });
    }
    return { Flags: out, LimitExceeded: false };
}

async function resolveSourcedFromEdgeTypeIds(ctx: VisibilityRuleContext): Promise<string[]> {
    const targetLower = SOURCED_FROM_EDGE_TYPE.toLowerCase();
    if (GraphEngine.Instance.Loaded && GraphEngine.Instance.ProviderToUse === ctx.Provider) {
        const ids = Array.from(
            new UUIDSet(
                GraphEngine.Instance.EdgeTypes
                    .filter((et) => Boolean(et.Name && et.Name.trim().toLowerCase() === targetLower && et.ID))
                    .map((et) => et.ID),
            ),
        );
        if (ids.length > 0) {
            return ids;
        }
    }
    if (!ctx.Provider.EntityByName(GRAPH_EDGE_TYPES_ENTITY) || !isRunViewProvider(ctx.Provider)) {
        return [];
    }
    let systemUser: UserInfo | null = null;
    try {
        systemUser = (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? null;
    } catch (err: unknown) {
        LogError(
            `CoreVisibilityRules: failed resolving system user for SourcedFrom edge type lookup: ${err instanceof Error ? err.message : String(err)}`,
        );
        systemUser = null;
    }
    if (!systemUser) {
        return [];
    }
    const res = await readRuleRows<{ ID: string; Name?: string | null }>(
        ctx,
        systemUser,
        GRAPH_EDGE_TYPES_ENTITY,
        ['ID', 'Name'],
        '',
    );
    if (res.LimitExceeded || !res.Rows || res.Rows.length === 0) {
        return [];
    }
    return Array.from(
        new UUIDSet(
            res.Rows
                .filter((r) => Boolean(r.Name && r.Name.trim().toLowerCase() === targetLower && r.ID))
                .map((r) => r.ID),
        ),
    );
}

async function allPrincipalsApproveGraph(
    graphID: string,
    ctx: VisibilityRuleContext,
    cache: Map<string, boolean>,
): Promise<boolean> {
    const cacheKey = NormalizeUUID(graphID);
    const cached = cache.get(cacheKey);
    if (cached !== undefined) {
        return cached;
    }
    // Delegate to GraphEngine.CanUserApproveGraph so Owner > direct 'None' deny > Admin/global
    // Graph: Approve Edges > per-graph Approve semantics are evaluated from a single source (Findings 356, 362).
    for (const principal of ctx.Principals) {
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(principal, graphID, ctx.Provider);
        if (!canApprove) {
            cache.set(cacheKey, false);
            return false;
        }
    }
    cache.set(cacheKey, true);
    return true;
}

async function resolveUnbackedTaxonomyProvisionalConceptIds(
    conceptIds: readonly string[],
    ctx: VisibilityRuleContext,
): Promise<{ readonly ConceptIDs: UUIDSet; readonly LimitExceeded: boolean }> {
    const out = new UUIDSet();
    if (
        conceptIds.length === 0 ||
        !isRunViewProvider(ctx.Provider) ||
        !ctx.Provider.EntityByName(PROPOSAL_LEDGER_ENTITY) ||
        !ctx.Provider.EntityByName(PROPOSAL_SOURCE_ENTITY)
    ) {
        return { ConceptIDs: out, LimitExceeded: false };
    }
    let systemUser: UserInfo | null = null;
    try {
        systemUser = (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? null;
    } catch (err: unknown) {
        LogError(
            `CoreVisibilityRules: failed resolving system user for Provisional taxonomy lookup: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { ConceptIDs: out, LimitExceeded: false };
    }
    if (!systemUser) {
        LogError('CoreVisibilityRules: system user unavailable for Provisional taxonomy lookup; failing closed.');
        return { ConceptIDs: out, LimitExceeded: false };
    }

    const proposalRes = await readRuleRowsByIdChunks<{ ID: string; AppliedGraphConceptID: string | null }>(
        ctx,
        systemUser,
        PROPOSAL_LEDGER_ENTITY,
        ['ID', 'AppliedGraphConceptID'],
        'AppliedGraphConceptID',
        conceptIds,
        `[Status] = 'Applied' AND [ProposalType] = 'Create Canon Concept' AND [SamplerStrategy] = '${EscapeSQLString(TAXONOMY_IMPORT_SAMPLER_STRATEGY)}'`,
    );
    if (proposalRes.LimitExceeded) {
        return { ConceptIDs: out, LimitExceeded: true };
    }
    if (!proposalRes.Rows || proposalRes.Rows.length === 0) {
        return { ConceptIDs: out, LimitExceeded: false };
    }

    const proposalIds = proposalRes.Rows.map((r) => r.ID).filter((id): id is string => Boolean(id));
    const sourceRes = await readRuleRowsByIdChunks<{ ID: string; ProposalID: string | null }>(
        ctx,
        systemUser,
        PROPOSAL_SOURCE_ENTITY,
        ['ID', 'ProposalID'],
        'ProposalID',
        proposalIds,
    );
    if (sourceRes.LimitExceeded) {
        return { ConceptIDs: out, LimitExceeded: true };
    }
    if (!sourceRes.Rows) {
        return { ConceptIDs: out, LimitExceeded: false };
    }

    const backedProposalIds = new UUIDSet(
        sourceRes.Rows.map((s) => s.ProposalID).filter((id): id is string => Boolean(id)),
    );
    for (const row of proposalRes.Rows) {
        if (row.ID && row.AppliedGraphConceptID && !backedProposalIds.Has(row.ID)) {
            out.Add(row.AppliedGraphConceptID);
        }
    }
    return { ConceptIDs: out, LimitExceeded: false };
}

async function readRuleRowsByIdChunks<T extends WithID>(
    ctx: VisibilityRuleContext,
    principal: UserInfo,
    entityName: string,
    fields: string[],
    idColumn: string,
    ids: readonly string[],
    extraPredicate?: string,
): Promise<RuleRowReadResult<T>> {
    if (ids.length === 0) {
        return { Rows: [], LimitExceeded: false };
    }
    const collected: T[] = [];
    for (let offset = 0; offset < ids.length; offset += VISIBILITY_ID_BATCH_SIZE) {
        const chunk = ids.slice(offset, offset + VISIBILITY_ID_BATCH_SIZE);
        const inClause = BuildSqlInClause(idColumn, chunk);
        const filter = extraPredicate ? `${extraPredicate} AND ${inClause}` : inClause;
        const res = await readRuleRows<T>(ctx, principal, entityName, fields, filter);
        if (res.LimitExceeded) {
            return { Rows: null, LimitExceeded: true };
        }
        if (res.Rows === null) {
            return { Rows: null, LimitExceeded: false };
        }
        collected.push(...res.Rows);
        if (collected.length > MAX_VISIBILITY_PROVENANCE_ROWS) {
            LogError(
                `CoreVisibilityRules: "${entityName}" exceeded cumulative safety ceiling of ${MAX_VISIBILITY_PROVENANCE_ROWS} rows; failing closed.`,
            );
            return { Rows: null, LimitExceeded: true };
        }
    }
    return { Rows: collected, LimitExceeded: false };
}

async function readRuleRows<T extends WithID>(
    ctx: VisibilityRuleContext,
    principal: UserInfo,
    entityName: string,
    fields: string[],
    filter: string,
): Promise<RuleRowReadResult<T>> {
    const rv = ctx.CreateRunView();
    const collected: T[] = [];
    const effectiveFields = fields.some((f) => f.trim().toLowerCase() === 'id') ? fields : ['ID', ...fields];
    let afterKey: CompositeKey | undefined;
    let lastIdNorm: string | null = null;

    // Findings 386 & 402: keyset-page via AfterKey on [ID] ASC so mid-read deletes can never
    // shift offsets and skip a private SourcedFrom edge, failing closed with an explicit D38
    // limit reason if the 100k safety ceiling is exceeded.
    let hasMore = true;
    while (hasMore) {
        const res: RunViewResult<T> = await rv.RunView<T>(
            {
                EntityName: entityName,
                Fields: effectiveFields,
                ExtraFilter: filter,
                OrderBy: '[ID] ASC',
                AfterKey: afterKey,
                MaxRows: VISIBILITY_PROVENANCE_PAGE_SIZE,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            principal,
        );
        if (!res.Success) {
            LogError(`CoreVisibilityRules: reading "${entityName}" failed for principal ${principal.ID}: ${res.ErrorMessage ?? 'unknown error'}`);
            return { Rows: null, LimitExceeded: false };
        }
        const page = res.Results ?? [];
        collected.push(...page);
        if (collected.length > MAX_VISIBILITY_PROVENANCE_ROWS) {
            LogError(
                `CoreVisibilityRules: "${entityName}" exceeded safety ceiling of ${MAX_VISIBILITY_PROVENANCE_ROWS} rows (read ${collected.length}); failing closed.`,
            );
            return { Rows: null, LimitExceeded: true };
        }
        if (page.length < VISIBILITY_PROVENANCE_PAGE_SIZE) {
            hasMore = false;
            break;
        }
        const lastRow = page[page.length - 1];
        const nextId = typeof lastRow?.ID === 'string' ? lastRow.ID.trim() : '';
        const nextIdNorm = nextId.toLowerCase();
        if (!nextId || nextIdNorm === lastIdNorm) {
            LogError(`CoreVisibilityRules: keyset pagination on "${entityName}" could not advance past ID "${nextId}"; failing closed.`);
            return { Rows: null, LimitExceeded: false };
        }
        lastIdNorm = nextIdNorm;
        afterKey = CompositeKey.FromID(nextId); // first-pk-ok: all core visibility entities use single GUID PK 'ID'
    }
    return { Rows: collected, LimitExceeded: false };
}

/** Tree-shaking anchor registering all core {@link BaseVisibilityRule} classes. */
export function LoadCoreVisibilityRules(): void {
    void ArtifactVisibilityRule;
    void GraphConceptVisibilityRule;
    void AIAgentVisibilityRule;
    void AISkillVisibilityRule;
    void QueryVisibilityRule;
}
