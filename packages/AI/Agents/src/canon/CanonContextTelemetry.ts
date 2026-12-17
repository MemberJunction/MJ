/**
 * @fileoverview Persistence helpers for `MJ: AI Agent Context Items` telemetry (D13 / Frozen Test #7)
 * and `MJ: Audit Logs` Canon gap alerts (D44 / Slice 0.7).
 *
 * All telemetry writes are fault-isolated (failures log a warning and never break agent execution).
 * Hidden concept names, descriptions, and synonyms are NEVER written into `'Withheld'` telemetry
 * `Details` or into gap alert audit log rows.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'node:crypto';
import {
    LogError,
    LogWarning,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    CanUserReadEntity,
    IsFieldReadableByAll,
    type GraphEdgeView,
    type MJAIAgentContextItemEntity,
    type MJAuditLogEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { ParseDocRecordLinks } from '@memberjunction/ai-core-plus';
import { IndexByUUID, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    CanonAmbiguousTerm,
    CanonCitationRecordResult,
    CanonContextItemDetails,
    CanonContextItemType,
    CanonResolvedConceptItem,
    CanonStructuralEdgeItem,
    CanonStructuralNodeItem,
    CanonWithheldConceptTrace,
    RecordCitedContextItemsParams,
} from './canon-context-resolver.types';

/** Audit Log Type name recorded on `NO_MATCH` gap alerts (matches Slice 0.7 seeded metadata). */
export const CANON_GAP_NO_MATCH_AUDIT_TYPE = 'Graph Context No Match';
/** Audit Log Type name recorded on `AMBIGUOUS_CONCEPT` gap alerts (matches Slice 0.7 seeded metadata). */
export const CANON_GAP_AMBIGUOUS_AUDIT_TYPE = 'Graph Context Ambiguous Concept';

const AI_AGENT_CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
const GRAPH_CONCEPTS_ENTITY_LOWER = 'mj: graph concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_CONCEPT_ITEM_TYPE: CanonContextItemType = 'Graph Concept';
/** Entity-derived `ItemType` for polymorphic `ItemEntityID`+`ItemRecordID` structural graph nodes and edges (Findings 542, 559 / D13). */
const STRUCTURAL_NODE_ITEM_TYPE: CanonContextItemType = 'Other';
const MAX_AUDIT_DESCRIPTION_LENGTH = 1000; // Caps AuditLog.Description length
const MAX_AUDIT_TERM_LENGTH = 500; // Caps stored untrusted term text inside AuditLog.Details
const MAX_STRUCTURAL_RECORD_ID_LENGTH = 400; // Fits safely inside AIAgentContextItem.ItemRecordID NVARCHAR(450)

const ENTITIES_ENTITY_NAME = 'MJ: Entities';
const ENTITY_FIELDS_ENTITY_NAME = 'MJ: Entity Fields';

/**
 * Sanitizes structural subgraph edge descriptions for every principal (`runUser + audience`)
 * before prompt assembly (Findings 559, 568, 570):
 * - For derived entity-metadata edges (identified by `Origin === 'Derived'`, `derived:` ID,
 *   structured `Attributes.FieldName`/`TargetFieldName`, or `MJ: Entities` / `MJ: Entity Fields`
 *   endpoints): uses ONLY structured `Attributes.FieldName` / `TargetFieldName` (never string-parsing
 *   `Description` or gating on literal edge type names). Keeps `Description` ONLY when every
 *   referenced field exists as a real field on its owner entity AND passes `IsFieldReadableByAll`
 *   alongside `CanUserReadEntity` and `MJ: Entities.Name` / `MJ: Entity Fields.Name`; otherwise
 *   omits `Description` (`null`) fail-closed.
 * - For stored `MJ: Graph Edges`, checks `IsFieldReadableByAll` on `MJ: Graph Edges.Description`.
 */
export function SanitizeStructuralEdgesForPrincipals(
    edges: readonly GraphEdgeView[],
    principals: readonly UserInfo[],
    provider: IMetadataProvider | null | undefined,
): CanonStructuralEdgeItem[] {
    if (edges.length === 0) {
        return [];
    }
    const graphEdgesEntity = provider ? provider.EntityByName(GRAPH_EDGES_ENTITY) : undefined;
    const canReadStoredEdgeDesc = graphEdgesEntity ? IsFieldReadableByAll(graphEdgesEntity, 'Description', principals) : false;
    const entitiesEntity = provider ? provider.EntityByName(ENTITIES_ENTITY_NAME) : undefined;
    const canReadEntitiesName = entitiesEntity ? IsFieldReadableByAll(entitiesEntity, 'Name', principals) : false;
    const entityFieldsEntity = provider ? provider.EntityByName(ENTITY_FIELDS_ENTITY_NAME) : undefined;
    const canReadEntityFieldsName = entityFieldsEntity ? IsFieldReadableByAll(entityFieldsEntity, 'Name', principals) : false;
    const entitiesById = IndexByUUID(provider?.Entities ?? []);

    const resolveEntity = (entityId: string): ReturnType<IMetadataProvider['EntityByID']> =>
        provider?.EntityByID?.(entityId) ?? entitiesById.Get(entityId);

    const hasReadableRealField = (
        entity: ReturnType<IMetadataProvider['EntityByID']>,
        requestedFieldName: string,
    ): boolean => {
        if (!entity || !principals.every((p) => CanUserReadEntity(entity, p))) return false;
        const matchedField = entity.Fields?.find((f) => f.Name.toLowerCase() === requestedFieldName.toLowerCase());
        if (!matchedField) return false;
        return IsFieldReadableByAll(entity, matchedField.Name, principals);
    };

    return edges.map((edge) => {
        let description: string | null = edge.Description ?? null;
        if (description) {
            const isDerived = edge.Origin === 'Derived' || edge.ID.startsWith('derived:');
            const srcIsEntityMeta = edge.Source.EntityName.trim().toLowerCase() === ENTITIES_ENTITY_NAME.toLowerCase();
            const tgtIsEntityMeta = edge.Target.EntityName.trim().toLowerCase() === ENTITIES_ENTITY_NAME.toLowerCase();
            const srcIsFieldMeta = edge.Source.EntityName.trim().toLowerCase() === ENTITY_FIELDS_ENTITY_NAME.toLowerCase();
            const attrs = edge.Attributes && typeof edge.Attributes === 'object' ? edge.Attributes : null;
            const fieldName = typeof attrs?.['FieldName'] === 'string' && attrs['FieldName'].trim() ? attrs['FieldName'].trim() : null;
            const targetFieldName = typeof attrs?.['TargetFieldName'] === 'string' && attrs['TargetFieldName'].trim() ? attrs['TargetFieldName'].trim() : null;

            if (isDerived || fieldName || targetFieldName || srcIsEntityMeta || tgtIsEntityMeta || srcIsFieldMeta) {
                // Finding 568: fail closed whenever a real readable field cannot be identified from structured Attributes.
                let allowed = Boolean(canReadEntitiesName && canReadEntityFieldsName && fieldName);
                if (allowed && fieldName) {
                    const ownerEntityId = srcIsFieldMeta ? edge.Target.RecordID : edge.Source.RecordID;
                    allowed = hasReadableRealField(resolveEntity(ownerEntityId), fieldName);
                }
                if (allowed && targetFieldName) {
                    allowed = hasReadableRealField(resolveEntity(edge.Target.RecordID), targetFieldName);
                }
                if (!allowed) {
                    description = null;
                }
            } else if (!canReadStoredEdgeDesc) {
                description = null;
            }
        }
        return {
            ID: edge.ID,
            TypeName: edge.TypeName,
            Source: edge.Source,
            Target: edge.Target,
            IsDirected: edge.IsDirected,
            Weight: edge.Weight,
            Description: description,
            Status: edge.Status,
        };
    });
}

/** D34 random-holdout telemetry payload persisted on BOTH Holdout and Control arms (Findings 597 & 1172). */
export interface PersistRandomHoldoutTelemetry {
    readonly Arm: 'Holdout' | 'Control';
    readonly Bucket: number;
    readonly WithheldConcepts: readonly CanonResolvedConceptItem[];
    readonly DecisionClass: string;
    readonly HoldoutRate: number;
    readonly Seed: string;
    /** Optional graph ID anchoring the arm-marker row when a holdout-enabled run resolves zero concepts. */
    readonly AnchorGraphID?: string | null;
}

/** Parameters for writing `'Injected'`, `'Withheld'`, and optional `'Retrieved'` telemetry rows. */
export interface PersistContextTelemetryParams {
    readonly AgentRunID?: string | null;
    readonly AgentRunStepID?: string | null;
    readonly AgentSessionID?: string | null;
    readonly ConversationDetailID?: string | null;
    readonly InjectedConcepts: readonly CanonResolvedConceptItem[];
    /** Admitted visible non-concept structural subgraph nodes to record as `'Injected'` (Finding 542 / D13). */
    readonly InjectedStructuralNodes?: readonly CanonStructuralNodeItem[];
    /** Rendered structural subgraph edges to record as `'Injected'` (Finding 559 / D13). */
    readonly InjectedStructuralEdges?: readonly CanonStructuralEdgeItem[];
    readonly WithheldConcepts: readonly CanonWithheldConceptTrace[];
    /** D34 per-decision-class random-holdout withholdings persisted with the run (Finding 597). */
    readonly RandomHoldout?: PersistRandomHoldoutTelemetry | null;
    readonly RetrievedConcepts?: readonly CanonResolvedConceptItem[];
    readonly RecordRetrieved: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}

interface TelemetryRunScope {
    readonly AgentRunID: string | null;
    readonly AgentRunStepID: string | null;
    readonly AgentSessionID: string | null;
    readonly ConversationDetailID: string | null;
}

type ContextItemSavePayload =
    | ({ readonly Kind: 'Concept' } & SaveConceptContextItemInput)
    | ({ readonly Kind: 'Structural' } & SaveStructuralContextItemInput);

function buildTelemetryRunScope(params: {
    readonly AgentRunID?: string | null;
    readonly AgentRunStepID?: string | null;
    readonly AgentSessionID?: string | null;
    readonly ConversationDetailID?: string | null;
}): TelemetryRunScope {
    return {
        AgentRunID: params.AgentRunID ?? null,
        AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
        AgentSessionID: params.AgentSessionID ?? null,
        ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
    };
}

function buildHoldoutDetailsFragment(
    holdout: PersistRandomHoldoutTelemetry | null | undefined,
): Partial<CanonContextItemDetails> {
    if (!holdout) {
        return {};
    }
    return {
        HoldoutArm: holdout.Arm,
        HoldoutBucket: holdout.Bucket,
        HoldoutDecisionClass: holdout.DecisionClass,
        HoldoutRate: holdout.HoldoutRate,
        HoldoutSeed: holdout.Seed,
    };
}

function buildAllowedConceptPayload(
    concept: CanonResolvedConceptItem,
    eventType: 'Retrieved' | 'Injected',
    rank: number,
    scope: TelemetryRunScope,
    holdout?: PersistRandomHoldoutTelemetry | null,
): ContextItemSavePayload {
    const details: CanonContextItemDetails = {
        Version: 1,
        Strategy: concept.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
        Lane: 'Canon',
        EffectiveScore: roundScore4(concept.Score),
        StatusAtInjection: concept.Status,
        IsCanonicalAtInjection: concept.Status === 'Approved',
        VisibilityOutcome: 'Allowed',
        GraphID: concept.GraphID,
        OriginRoute: concept.OriginRoute,
        ...(eventType === 'Injected' ? buildHoldoutDetailsFragment(holdout) : {}),
    };
    return {
        Kind: 'Concept',
        ...scope,
        EventType: eventType,
        GraphConceptID: concept.ConceptID,
        Rank: rank,
        Similarity: clampDecimal54(concept.Score),
        Details: details,
    };
}

function buildConceptContextItemPayloads(
    params: PersistContextTelemetryParams,
    scope: TelemetryRunScope,
): {
    readonly Retrieved: ContextItemSavePayload[];
    readonly Injected: ContextItemSavePayload[];
    readonly Withheld: ContextItemSavePayload[];
    readonly InjectedConceptCount: number;
    readonly HoldoutRowRecorded: boolean;
} {
    const retrieved: ContextItemSavePayload[] = [];
    if (params.RecordRetrieved && params.RetrievedConcepts && params.RetrievedConcepts.length > 0) {
        const seenRetrieved = new UUIDSet();
        for (let i = 0; i < params.RetrievedConcepts.length; i++) {
            const c = params.RetrievedConcepts[i];
            if (seenRetrieved.Has(c.ConceptID)) continue;
            seenRetrieved.Add(c.ConceptID);
            retrieved.push(buildAllowedConceptPayload(c, 'Retrieved', i + 1, scope));
        }
    }

    const injected: ContextItemSavePayload[] = [];
    const seenInjected = new UUIDSet();
    for (let i = 0; i < params.InjectedConcepts.length; i++) {
        const c = params.InjectedConcepts[i];
        if (seenInjected.Has(c.ConceptID)) continue;
        seenInjected.Add(c.ConceptID);
        injected.push(buildAllowedConceptPayload(c, 'Injected', i + 1, scope, params.RandomHoldout));
    }

    // Frozen Test #7 — visibility outcome recorded with ZERO hidden concept text.
    const withheld: ContextItemSavePayload[] = [];
    const seenWithheld = new UUIDSet();
    for (const w of params.WithheldConcepts) {
        if (!w.ConceptID || seenWithheld.Has(w.ConceptID) || seenInjected.Has(w.ConceptID)) {
            continue;
        }
        seenWithheld.Add(w.ConceptID);
        const details: CanonContextItemDetails = {
            Version: 1,
            Strategy: w.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
            Lane: 'Canon',
            VisibilityOutcome: w.VisibilityOutcome,
            WithholdReason: 'Permission',
            GraphID: w.GraphID,
            OriginRoute: w.OriginRoute,
        };
        withheld.push({
            Kind: 'Concept',
            ...scope,
            EventType: 'Withheld',
            GraphConceptID: w.ConceptID,
            Rank: null,
            Similarity: clampDecimal54(w.Score),
            Details: details,
        });
    }

    // D34 / Findings 597 & 1172 — persist random-holdout withholdings AND arm/bucket metadata on BOTH arms.
    let holdoutWithheldCount = 0;
    if (params.RandomHoldout && params.RandomHoldout.WithheldConcepts.length > 0) {
        const holdoutFragment = buildHoldoutDetailsFragment(params.RandomHoldout);
        for (const c of params.RandomHoldout.WithheldConcepts) {
            if (!c.ConceptID || seenWithheld.Has(c.ConceptID) || seenInjected.Has(c.ConceptID)) {
                continue;
            }
            seenWithheld.Add(c.ConceptID);
            holdoutWithheldCount++;
            const details: CanonContextItemDetails = {
                Version: 1,
                Strategy: c.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
                Lane: 'Canon',
                EffectiveScore: roundScore4(c.Score),
                StatusAtInjection: c.Status,
                IsCanonicalAtInjection: c.Status === 'Approved',
                VisibilityOutcome: 'Allowed',
                WithholdReason: 'Random Holdout',
                ...holdoutFragment,
                GraphID: c.GraphID,
                OriginRoute: c.OriginRoute,
            };
            withheld.push({
                Kind: 'Concept',
                ...scope,
                EventType: 'Withheld',
                GraphConceptID: c.ConceptID,
                Rank: null,
                Similarity: clampDecimal54(c.Score),
                Details: details,
            });
        }
    }

    return {
        Retrieved: retrieved,
        Injected: injected,
        Withheld: withheld,
        InjectedConceptCount: seenInjected.Size,
        HoldoutRowRecorded: Boolean(params.RandomHoldout) && (injected.length > 0 || holdoutWithheldCount > 0),
    };
}

function buildHoldoutArmMarkerPayload(
    holdout: PersistRandomHoldoutTelemetry | null | undefined,
    alreadyRecorded: boolean,
    scope: TelemetryRunScope,
    provider: IMetadataProvider,
): ContextItemSavePayload[] {
    if (!holdout || alreadyRecorded) {
        return [];
    }
    const anchorGraphId = holdout.AnchorGraphID?.trim() || null;
    const graphsEntityId = anchorGraphId ? provider.EntityByName(GRAPHS_ENTITY)?.ID?.trim() || '' : '';
    const runsEntityId = provider.EntityByName('MJ: AI Agent Runs')?.ID?.trim() || '';
    const itemEntityId = graphsEntityId || runsEntityId || provider.EntityByName(AI_AGENT_CONTEXT_ITEMS_ENTITY)?.ID?.trim() || '';
    const itemRecordId = (graphsEntityId && anchorGraphId) || scope.AgentRunID || scope.AgentSessionID || holdout.Seed;
    if (!itemEntityId || !itemRecordId) {
        return [];
    }
    return [
        {
            Kind: 'Structural',
            ...scope,
            EventType: 'Other',
            ItemEntityID: itemEntityId,
            ItemRecordID: itemRecordId.slice(0, MAX_STRUCTURAL_RECORD_ID_LENGTH),
            Rank: null,
            Similarity: null,
            Details: {
                Version: 1,
                Strategy: 'Other',
                Lane: 'Canon',
                VisibilityOutcome: 'Allowed',
                ...buildHoldoutDetailsFragment(holdout),
                ...(anchorGraphId ? { GraphID: anchorGraphId } : {}),
            },
        },
    ];
}

function buildStructuralContextItemPayloads(
    params: PersistContextTelemetryParams,
    scope: TelemetryRunScope,
    provider: IMetadataProvider,
    conceptRankOffset: number,
): ContextItemSavePayload[] {
    const payloads: ContextItemSavePayload[] = [];
    const injectedStructuralNodes = params.InjectedStructuralNodes ?? [];
    if (injectedStructuralNodes.length > 0) {
        const seenStructural = new Set<string>();
        for (let i = 0; i < injectedStructuralNodes.length; i++) {
            const node = injectedStructuralNodes[i];
            const entityId = node.EntityID?.trim() || provider.EntityByName(node.EntityName)?.ID?.trim() || '';
            const recordId = node.RecordID?.trim() || '';
            if (!entityId || !recordId) continue;
            const dedupKey = `${NormalizeUUID(entityId)}|${NormalizeUUID(recordId)}`;
            if (seenStructural.has(dedupKey)) continue;
            seenStructural.add(dedupKey);
            const score = typeof node.PathWeight === 'number' && Number.isFinite(node.PathWeight) ? node.PathWeight : 1;
            payloads.push({
                Kind: 'Structural',
                ...scope,
                EventType: 'Injected',
                ItemEntityID: entityId,
                ItemRecordID: recordId,
                Rank: conceptRankOffset + i + 1,
                Similarity: clampDecimal54(score),
                Details: {
                    Version: 1,
                    Strategy: 'Graph Expansion',
                    Lane: 'Canon',
                    EffectiveScore: roundScore4(score),
                    VisibilityOutcome: 'Allowed',
                    OriginRoute: 'Subgraph',
                },
            });
        }
    }

    const injectedStructuralEdges = params.InjectedStructuralEdges ?? [];
    if (injectedStructuralEdges.length > 0) {
        const graphEdgesEntityId = provider.EntityByName(GRAPH_EDGES_ENTITY)?.ID?.trim() || '';
        const seenEdges = new Set<string>();
        const edgeRankOffset = conceptRankOffset + injectedStructuralNodes.length;
        for (let i = 0; i < injectedStructuralEdges.length; i++) {
            const edge = injectedStructuralEdges[i];
            const entityId =
                graphEdgesEntityId ||
                edge.Source.EntityID?.trim() ||
                provider.EntityByName(edge.Source.EntityName)?.ID?.trim() ||
                '';
            const rawEdgeId =
                edge.ID?.trim() ||
                `${edge.TypeName}:${edge.Source.EntityName}:${NormalizeUUID(edge.Source.RecordID)}->${edge.Target.EntityName}:${NormalizeUUID(edge.Target.RecordID)}`;
            // Finding 570: hash derived edge IDs (which embed field names and can exceed 400 chars) so
            // withheld field names never land in AIAgentContextItem.ItemRecordID and truncation cannot collide.
            const recordId = rawEdgeId.startsWith('derived:')
                ? `derived-sha256:${createHash('sha256').update(rawEdgeId, 'utf8').digest('hex')}`
                : rawEdgeId.slice(0, MAX_STRUCTURAL_RECORD_ID_LENGTH);
            if (!entityId || !recordId) continue;
            const dedupKey = `${NormalizeUUID(entityId)}|${recordId.toLowerCase()}`;
            if (seenEdges.has(dedupKey)) continue;
            seenEdges.add(dedupKey);
            const score = typeof edge.Weight === 'number' && Number.isFinite(edge.Weight) ? edge.Weight : 1;
            payloads.push({
                Kind: 'Structural',
                ...scope,
                EventType: 'Injected',
                ItemEntityID: entityId,
                ItemRecordID: recordId,
                Rank: edgeRankOffset + i + 1,
                Similarity: clampDecimal54(score),
                Details: {
                    Version: 1,
                    Strategy: 'Graph Expansion',
                    Lane: 'Canon',
                    EffectiveScore: roundScore4(score),
                    VisibilityOutcome: 'Allowed',
                    OriginRoute: 'Subgraph',
                },
            });
        }
    }

    return payloads;
}

async function persistContextItemBatch(
    provider: IMetadataProvider,
    writer: UserInfo,
    payloads: readonly ContextItemSavePayload[],
): Promise<string[]> {
    const createdIds: string[] = [];
    for (const payload of payloads) {
        const id =
            payload.Kind === 'Concept'
                ? await saveConceptContextItem(provider, writer, payload)
                : await saveStructuralContextItem(provider, writer, payload);
        if (id) createdIds.push(id);
    }
    return createdIds;
}

/**
 * Persists `MJ: AI Agent Context Items` rows for:
 * - Every shown concept (`EventType = 'Injected'`, `VisibilityOutcome = 'Allowed'`, stamped with
 *   `HoldoutArm`/`HoldoutBucket`/`HoldoutRate`/`HoldoutSeed`/`HoldoutDecisionClass` on both arms when holdout is enabled)
 * - Every admitted structural subgraph node/edge (`EventType = 'Injected'`, `ItemType = 'Other'`)
 * - Every permission-withheld concept (`EventType = 'Withheld'`, `VisibilityOutcome = 'Hidden' | 'Redacted'`,
 *   `WithholdReason = 'Permission'`, storing ZERO hidden concept text; Frozen Test #7)
 * - Every D34 random-holdout concept (`EventType = 'Withheld'`, `VisibilityOutcome = 'Allowed'`,
 *   `WithholdReason = 'Random Holdout'`, plus arm/bucket/rate/seed/class metadata) and an arm-marker row
 *   when holdout is enabled on a zero-concept run (Findings 597 & 1172)
 * - Optionally every retrieved concept (`EventType = 'Retrieved'`) when `RecordRetrieved` is `true`
 *
 * Requires either `AgentRunID` or `AgentSessionID` (entity table-level validation rule).
 * Returns the IDs of all persisted rows.
 */
export async function PersistCanonContextItems(
    params: PersistContextTelemetryParams,
): Promise<string[]> {
    if (!params.AgentRunID && !params.AgentSessionID) {
        return [];
    }
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        LogWarning('CanonContextTelemetry: skipping PersistCanonContextItems because no metadata provider or ContextUser.OwningProvider is available.');
        return [];
    }
    if (!provider.EntityByName(AI_AGENT_CONTEXT_ITEMS_ENTITY)) {
        return [];
    }
    const writer = await resolveTelemetryWriter(provider, params.ContextUser);
    const scope = buildTelemetryRunScope(params);
    const conceptPayloads = buildConceptContextItemPayloads(params, scope);
    const structuralPayloads = buildStructuralContextItemPayloads(
        params,
        scope,
        provider,
        conceptPayloads.InjectedConceptCount,
    );
    const armMarkerPayloads = buildHoldoutArmMarkerPayload(
        params.RandomHoldout,
        conceptPayloads.HoldoutRowRecorded,
        scope,
        provider,
    );
    return persistContextItemBatch(provider, writer, [
        ...conceptPayloads.Retrieved,
        ...conceptPayloads.Injected,
        ...structuralPayloads,
        ...conceptPayloads.Withheld,
        ...armMarkerPayloads,
    ]);
}

/**
 * Parses `ResponseText` using the shipped inline wiki citation parser (`ParseDocRecordLinks`,
 * MJ #6963 — zero second short-ID format), matches cited `[[MJ: Graph Concepts|ID|Name]]`
 * tokens against `InjectedConcepts`, and writes one `'Cited'` row per unique cited concept
 * into `MJ: AI Agent Context Items` (D11 / D13).
 */
export async function RecordCitedCanonConcepts(
    params: RecordCitedContextItemsParams,
): Promise<CanonCitationRecordResult> {
    const links = ParseDocRecordLinks(params.ResponseText ?? '');
    const injectedById = new UUIDMap<CanonResolvedConceptItem>();
    for (const c of params.InjectedConcepts) {
        injectedById.Set(c.ConceptID, c);
    }

    const citedIds: string[] = [];
    const seenCited = new UUIDSet();
    const unapprovedOrUnknown: Array<{ readonly RecordID: string; readonly DisplayName: string }> = [];
    const seenUnknown = new Set<string>();
    const injectedStructuralByKey = new Map<string, CanonStructuralNodeItem>();
    for (const node of params.InjectedStructuralNodes ?? []) {
        const sKey = `${node.EntityName.trim().toLowerCase()}|${NormalizeUUID(node.RecordID)}`;
        if (!injectedStructuralByKey.has(sKey)) {
            injectedStructuralByKey.set(sKey, node);
        }
    }
    const citedStructuralNodes: CanonStructuralNodeItem[] = [];
    const seenCitedStructural = new Set<string>();

    for (const link of links) {
        const entityLower = link.EntityName.trim().toLowerCase();
        const recordId = link.RecordID.trim();
        if (!recordId) continue;

        if (entityLower === GRAPH_CONCEPTS_ENTITY_LOWER) {
            const injected = injectedById.Get(recordId);
            if (injected) {
                if (!seenCited.Has(injected.ConceptID)) {
                    seenCited.Add(injected.ConceptID);
                    citedIds.push(injected.ConceptID);
                }
            } else {
                const unknownKey = NormalizeUUID(recordId);
                if (!seenUnknown.has(unknownKey)) {
                    seenUnknown.add(unknownKey);
                    unapprovedOrUnknown.push({ RecordID: recordId, DisplayName: link.DisplayName });
                }
            }
            continue;
        }

        if (injectedStructuralByKey.size > 0) {
            const sKey = `${entityLower}|${NormalizeUUID(recordId)}`;
            const matchedStructural = injectedStructuralByKey.get(sKey);
            if (matchedStructural && !seenCitedStructural.has(sKey)) {
                seenCitedStructural.add(sKey);
                citedStructuralNodes.push(matchedStructural);
            }
        }
    }

    const explicitIds = Array.isArray(params.ExplicitCitedConceptIDs) ? params.ExplicitCitedConceptIDs : [];
    for (const rawExplicitId of explicitIds) {
        const recordId = typeof rawExplicitId === 'string' ? rawExplicitId.trim() : '';
        if (!recordId) continue;
        const injected = injectedById.Get(recordId);
        if (injected) {
            if (!seenCited.Has(injected.ConceptID)) {
                seenCited.Add(injected.ConceptID);
                citedIds.push(injected.ConceptID);
            }
        } else {
            const unknownKey = NormalizeUUID(recordId);
            if (!seenUnknown.has(unknownKey)) {
                seenUnknown.add(unknownKey);
                unapprovedOrUnknown.push({ RecordID: recordId, DisplayName: recordId });
            }
        }
    }

    const uncitedIds = params.InjectedConcepts
        .map((c) => c.ConceptID)
        .filter((id) => !seenCited.Has(id));

    const createdContextItemIDs: string[] = [];
    const hasRunOrSession = Boolean(params.AgentRunID || params.AgentSessionID);
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    const hasAnyCited = citedIds.length > 0 || citedStructuralNodes.length > 0;
    if (hasRunOrSession && hasAnyCited && !provider) {
        LogWarning('CanonContextTelemetry: skipping RecordCitedCanonConcepts persistence because no metadata provider or ContextUser.OwningProvider is available.');
    }
    if (hasRunOrSession && hasAnyCited && provider && provider.EntityByName(AI_AGENT_CONTEXT_ITEMS_ENTITY)) {
        const writer = await resolveTelemetryWriter(provider, params.ContextUser);
        const citationSource = params.CitationSource ?? 'Agent Response';
        for (let i = 0; i < citedIds.length; i++) {
            const cid = citedIds[i];
            const concept = injectedById.Get(cid);
            if (!concept) continue;
            const details: CanonContextItemDetails = {
                Version: 1,
                Strategy: concept.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
                Lane: 'Canon',
                EffectiveScore: roundScore4(concept.Score),
                StatusAtInjection: concept.Status,
                IsCanonicalAtInjection: concept.Status === 'Approved',
                CitationSource: citationSource,
                VisibilityOutcome: 'Allowed',
                GraphID: concept.GraphID,
                OriginRoute: concept.OriginRoute,
            };
            const id = await saveConceptContextItem(provider, writer, {
                AgentRunID: params.AgentRunID ?? null,
                AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
                AgentSessionID: params.AgentSessionID ?? null,
                ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
                EventType: 'Cited',
                GraphConceptID: concept.ConceptID,
                Rank: i + 1,
                Similarity: clampDecimal54(concept.Score),
                Details: details,
            });
            if (id) createdContextItemIDs.push(id);
        }
        for (let i = 0; i < citedStructuralNodes.length; i++) {
            const node = citedStructuralNodes[i];
            const entityId = node.EntityID?.trim() || provider.EntityByName(node.EntityName)?.ID?.trim() || '';
            if (!entityId || !node.RecordID?.trim()) continue;
            const score = typeof node.PathWeight === 'number' && Number.isFinite(node.PathWeight) ? node.PathWeight : 1;
            const details: CanonContextItemDetails = {
                Version: 1,
                Strategy: 'Graph Expansion',
                Lane: 'Canon',
                EffectiveScore: roundScore4(score),
                CitationSource: citationSource,
                VisibilityOutcome: 'Allowed',
                OriginRoute: 'Subgraph',
            };
            const id = await saveStructuralContextItem(provider, writer, {
                AgentRunID: params.AgentRunID ?? null,
                AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
                AgentSessionID: params.AgentSessionID ?? null,
                ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
                EventType: 'Cited',
                ItemEntityID: entityId,
                ItemRecordID: node.RecordID.trim(),
                Rank: citedIds.length + i + 1,
                Similarity: clampDecimal54(score),
                Details: details,
            });
            if (id) createdContextItemIDs.push(id);
        }
    }

    return {
        CitedConceptIDs: citedIds,
        UncitedInjectedConceptIDs: uncitedIds,
        UnapprovedOrUnknownCitations: unapprovedOrUnknown,
        ...(citedStructuralNodes.length > 0
            ? { CitedStructuralNodeKeys: citedStructuralNodes.map((n) => `${n.EntityName}|${n.RecordID}`) }
            : {}),
        CreatedContextItemIDs: createdContextItemIDs,
    };
}

/** Parameters for emitting deduplicated D44 gap alert audit rows. */
export interface EmitGapAlertsParams {
    readonly UnknownTerms: readonly string[];
    readonly AmbiguousTerms: readonly CanonAmbiguousTerm[];
    readonly TargetGraph: MJGraphEntity | null;
    /**
     * Optional per-term target graph overrides (keyed by lowercased trimmed term), used so
     * withheld-hit gap alerts record against the withheld concept's owning graph (Finding 495)
     * rather than defaulting to `TargetGraph`.
     */
    readonly UnknownTermTargets?: ReadonlyMap<string, { readonly GraphID: string; readonly GraphName: string }>;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}

/**
 * Emits **one** deduplicated `MJ: Audit Logs` gap alert per unknown term (`Graph Context No Match`)
 * and per ambiguous term (`Graph Context Ambiguous Concept`), carrying ONLY permission-safe
 * `RecordID` + `Score` candidate references (never hidden concept names or text).
 */
export async function EmitCanonGapAlerts(params: EmitGapAlertsParams): Promise<string[]> {
    if (params.UnknownTerms.length === 0 && params.AmbiguousTerms.length === 0) {
        return [];
    }
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        LogWarning('CanonContextTelemetry: skipping EmitCanonGapAlerts because no metadata provider or ContextUser.OwningProvider is available.');
        return [];
    }
    if (!provider.EntityByName(AUDIT_LOGS_ENTITY)) {
        return [];
    }

    const noMatchType = findAuditLogType(provider, CANON_GAP_NO_MATCH_AUDIT_TYPE);
    const ambiguousType = findAuditLogType(provider, CANON_GAP_AMBIGUOUS_AUDIT_TYPE);
    const graphsEntityId = provider.EntityByName(GRAPHS_ENTITY)?.ID ?? null;
    const writer = await resolveTelemetryWriter(provider, params.ContextUser);
    const createdIds: string[] = [];

    const graphName = params.TargetGraph?.Name ?? 'Canon';
    const graphId = params.TargetGraph?.ID ?? null;

    const seenUnknown = new Set<string>();
    for (const rawTerm of params.UnknownTerms) {
        const term = rawTerm.trim();
        if (!term) continue;
        const key = term.toLowerCase();
        if (seenUnknown.has(key) || !noMatchType) continue;
        seenUnknown.add(key);

        const cappedTerm = term.slice(0, MAX_AUDIT_TERM_LENGTH);
        const termTarget = params.UnknownTermTargets?.get(key);
        const rowGraphId = termTarget?.GraphID ?? graphId;
        const rowGraphName = termTarget?.GraphName ?? graphName;
        const id = await saveAuditLogRow(provider, writer, {
            UserID: params.ContextUser.ID,
            AuditLogTypeID: noMatchType.ID,
            EntityID: rowGraphId ? graphsEntityId : null,
            RecordID: rowGraphId,
            Description: `Canon gap alert (NO_MATCH) in '${rowGraphName}' for term "${cappedTerm}"`.slice(
                0,
                MAX_AUDIT_DESCRIPTION_LENGTH,
            ),
            Details: JSON.stringify({
                graphName: rowGraphName,
                question: cappedTerm,
                term: cappedTerm,
                resolution: 'NO_MATCH',
                candidates: [],
                userId: params.ContextUser.ID,
            }),
        });
        if (id) createdIds.push(id);
    }

    const seenAmbiguous = new Set<string>();
    for (const amb of params.AmbiguousTerms) {
        const term = amb.Term.trim();
        if (!term) continue;
        const key = term.toLowerCase();
        if (seenAmbiguous.has(key) || !ambiguousType) continue;
        seenAmbiguous.add(key);

        const cappedTerm = term.slice(0, MAX_AUDIT_TERM_LENGTH);
        const firstGraphId = amb.Candidates[0]?.GraphID ?? graphId;
        const firstGraphName = amb.Candidates[0]?.GraphName ?? graphName;
        const id = await saveAuditLogRow(provider, writer, {
            UserID: params.ContextUser.ID,
            AuditLogTypeID: ambiguousType.ID,
            EntityID: firstGraphId ? graphsEntityId : null,
            RecordID: firstGraphId,
            Description: `Canon gap alert (AMBIGUOUS_CONCEPT) in '${firstGraphName}' (${amb.Candidates.length} candidates) for term "${cappedTerm}"`.slice(
                0,
                MAX_AUDIT_DESCRIPTION_LENGTH,
            ),
            Details: JSON.stringify({
                graphName: firstGraphName,
                question: cappedTerm,
                term: cappedTerm,
                resolution: 'AMBIGUOUS_CONCEPT',
                // Permission-safe: RecordID & Score only (never concept names/text).
                candidates: amb.Candidates.map((c) => ({ RecordID: c.ConceptID, Score: c.Score })),
                userId: params.ContextUser.ID,
            }),
        });
        if (id) createdIds.push(id);
    }

    return createdIds;
}

interface SaveConceptContextItemInput {
    readonly AgentRunID: string | null;
    readonly AgentRunStepID: string | null;
    readonly AgentSessionID: string | null;
    readonly ConversationDetailID: string | null;
    readonly EventType: MJAIAgentContextItemEntity['EventType'];
    readonly GraphConceptID: string;
    readonly Rank: number | null;
    readonly Similarity: number | null;
    readonly Details: CanonContextItemDetails;
}

async function saveConceptContextItem(
    provider: IMetadataProvider,
    writer: UserInfo,
    input: SaveConceptContextItemInput,
): Promise<string | null> {
    try {
        const row = await provider.GetEntityObject<MJAIAgentContextItemEntity>(
            AI_AGENT_CONTEXT_ITEMS_ENTITY,
            writer,
        );
        if (!row) {
            return null;
        }
        row.NewRecord();
        row.AgentRunID = input.AgentRunID;
        row.AgentRunStepID = input.AgentRunStepID;
        row.AgentSessionID = input.AgentSessionID;
        row.ConversationDetailID = input.ConversationDetailID;
        row.EventType = input.EventType;
        row.ItemType = GRAPH_CONCEPT_ITEM_TYPE;
        row.GraphConceptID = input.GraphConceptID;
        row.Rank = input.Rank;
        row.Similarity = input.Similarity;
        row.Details = JSON.stringify(input.Details);

        const saved = await row.Save();
        if (!saved) {
            LogWarning(
                `CanonContextTelemetry: failed saving ${input.EventType} context item for concept '${input.GraphConceptID}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
            return null;
        }
        return row.ID;
    } catch (err: unknown) {
        LogWarning(
            `CanonContextTelemetry: exception saving ${input.EventType} context item: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

interface SaveStructuralContextItemInput {
    readonly AgentRunID: string | null;
    readonly AgentRunStepID: string | null;
    readonly AgentSessionID: string | null;
    readonly ConversationDetailID: string | null;
    readonly EventType: MJAIAgentContextItemEntity['EventType'];
    readonly ItemEntityID: string;
    readonly ItemRecordID: string;
    readonly Rank: number | null;
    readonly Similarity: number | null;
    readonly Details: CanonContextItemDetails;
}

async function saveStructuralContextItem(
    provider: IMetadataProvider,
    writer: UserInfo,
    input: SaveStructuralContextItemInput,
): Promise<string | null> {
    try {
        const row = await provider.GetEntityObject<MJAIAgentContextItemEntity>(
            AI_AGENT_CONTEXT_ITEMS_ENTITY,
            writer,
        );
        if (!row) {
            return null;
        }
        row.NewRecord();
        row.AgentRunID = input.AgentRunID;
        row.AgentRunStepID = input.AgentRunStepID;
        row.AgentSessionID = input.AgentSessionID;
        row.ConversationDetailID = input.ConversationDetailID;
        row.EventType = input.EventType;
        row.ItemType = STRUCTURAL_NODE_ITEM_TYPE;
        row.ItemEntityID = input.ItemEntityID;
        row.ItemRecordID = input.ItemRecordID;
        row.Rank = input.Rank;
        row.Similarity = input.Similarity;
        row.Details = JSON.stringify(input.Details);

        const saved = await row.Save();
        if (!saved) {
            LogWarning(
                `CanonContextTelemetry: failed saving ${input.EventType} structural context item (${input.ItemEntityID}|${input.ItemRecordID}): ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
            return null;
        }
        return row.ID;
    } catch (err: unknown) {
        LogWarning(
            `CanonContextTelemetry: exception saving ${input.EventType} structural context item: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

interface SaveAuditLogInput {
    readonly UserID: string;
    readonly AuditLogTypeID: string;
    readonly EntityID: string | null;
    readonly RecordID: string | null;
    readonly Description: string;
    readonly Details: string;
}

async function saveAuditLogRow(
    provider: IMetadataProvider,
    writer: UserInfo,
    input: SaveAuditLogInput,
): Promise<string | null> {
    try {
        const auditLog = await provider.GetEntityObject<MJAuditLogEntity>(AUDIT_LOGS_ENTITY, writer);
        if (!auditLog) {
            return null;
        }
        auditLog.NewRecord();
        auditLog.UserID = input.UserID;
        auditLog.AuditLogTypeID = input.AuditLogTypeID;
        auditLog.Status = 'Success';
        auditLog.EntityID = input.EntityID;
        auditLog.RecordID = input.RecordID;
        auditLog.Description = input.Description;
        auditLog.Details = input.Details;

        const saved = await auditLog.Save();
        if (!saved) {
            LogWarning(
                `CanonContextTelemetry: failed saving gap alert audit log: ${auditLog.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
            return null;
        }
        return auditLog.ID;
    } catch (err: unknown) {
        LogWarning(
            `CanonContextTelemetry: exception saving gap alert audit log: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

async function resolveTelemetryWriter(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        return sys ?? fallback;
    } catch (err: unknown) {
        LogError(
            `CanonContextTelemetry: failed resolving system user for telemetry write, falling back to caller: ${err instanceof Error ? err.message : String(err)}`,
        );
        return fallback;
    }
}

function findAuditLogType(provider: IMetadataProvider, name: string): { ID: string; Name: string } | undefined {
    const lower = name.trim().toLowerCase();
    return provider.AuditLogTypes?.find((t) => (t.Name ?? '').trim().toLowerCase() === lower);
}

function roundScore4(score: number): number {
    if (!Number.isFinite(score)) return 0;
    return Math.round(score * 10_000) / 10_000;
}

function clampDecimal54(score: number): number | null {
    if (!Number.isFinite(score)) return null;
    const clamped = Math.max(-9.9999, Math.min(9.9999, score));
    return Math.round(clamped * 10_000) / 10_000;
}
