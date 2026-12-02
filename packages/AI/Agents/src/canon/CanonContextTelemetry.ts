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

import {
    LogError,
    LogWarning,
    Metadata,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJAIAgentContextItemEntity,
    MJAuditLogEntity,
    MJGraphEntity,
} from '@memberjunction/core-entities';
import { ParseDocRecordLinks } from '@memberjunction/ai-core-plus';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    CanonAmbiguousTerm,
    CanonCitationRecordResult,
    CanonContextItemDetails,
    CanonResolvedConceptItem,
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
const GRAPHS_ENTITY = 'MJ: Graphs';
const MAX_AUDIT_DESCRIPTION_LENGTH = 1000; // Caps AuditLog.Description length
const MAX_AUDIT_TERM_LENGTH = 500; // Caps stored untrusted term text inside AuditLog.Details

/** Parameters for writing `'Injected'`, `'Withheld'`, and optional `'Retrieved'` telemetry rows. */
export interface PersistContextTelemetryParams {
    readonly AgentRunID?: string | null;
    readonly AgentRunStepID?: string | null;
    readonly AgentSessionID?: string | null;
    readonly ConversationDetailID?: string | null;
    readonly InjectedConcepts: readonly CanonResolvedConceptItem[];
    readonly WithheldConcepts: readonly CanonWithheldConceptTrace[];
    readonly RetrievedConcepts?: readonly CanonResolvedConceptItem[];
    readonly RecordRetrieved: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}

/**
 * Persists `MJ: AI Agent Context Items` rows for:
 * - Every shown concept (`EventType = 'Injected'`, `VisibilityOutcome = 'Allowed'`)
 * - Every withheld/hidden/redacted concept (`EventType = 'Withheld'`, `VisibilityOutcome = 'Hidden' | 'Redacted'`,
 *   storing ZERO hidden concept text — only `GraphConceptID` and structured outcome metadata; Frozen Test #7)
 * - Optionally every retrieved concept (`EventType = 'Retrieved'`) when `RecordRetrieved` is `true`
 *
 * Requires either `AgentRunID` or `AgentSessionID` (entity table-level validation rule).
 * Returns the IDs of all persisted rows.
 */
export async function PersistCanonContextItems(
    params: PersistContextTelemetryParams,
): Promise<string[]> {
    const hasRunOrSession = Boolean(params.AgentRunID || params.AgentSessionID);
    if (!hasRunOrSession) {
        return [];
    }
    const provider = params.Provider ?? Metadata.Provider;
    if (!provider || !provider.EntityByName(AI_AGENT_CONTEXT_ITEMS_ENTITY)) {
        return [];
    }
    const writer = await resolveTelemetryWriter(provider, params.ContextUser);
    const createdIds: string[] = [];

    // 1. Optional Retrieved rows
    if (params.RecordRetrieved && params.RetrievedConcepts && params.RetrievedConcepts.length > 0) {
        const seenRetrieved = new UUIDSet();
        for (let i = 0; i < params.RetrievedConcepts.length; i++) {
            const c = params.RetrievedConcepts[i];
            if (seenRetrieved.Has(c.ConceptID)) continue;
            seenRetrieved.Add(c.ConceptID);
            const details: CanonContextItemDetails = {
                Version: 1,
                Strategy: c.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
                Lane: 'Canon',
                EffectiveScore: roundScore4(c.Score),
                StatusAtInjection: c.Status,
                IsCanonicalAtInjection: c.Status === 'Approved',
                VisibilityOutcome: 'Allowed',
                GraphID: c.GraphID,
                OriginRoute: c.OriginRoute,
            };
            const id = await saveConceptContextItem(provider, writer, {
                AgentRunID: params.AgentRunID ?? null,
                AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
                AgentSessionID: params.AgentSessionID ?? null,
                ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
                EventType: 'Retrieved',
                GraphConceptID: c.ConceptID,
                Rank: i + 1,
                Similarity: clampDecimal54(c.Score),
                Details: details,
            });
            if (id) createdIds.push(id);
        }
    }

    // 2. Injected rows (shown concepts)
    const seenInjected = new UUIDSet();
    for (let i = 0; i < params.InjectedConcepts.length; i++) {
        const c = params.InjectedConcepts[i];
        if (seenInjected.Has(c.ConceptID)) continue;
        seenInjected.Add(c.ConceptID);
        const details: CanonContextItemDetails = {
            Version: 1,
            Strategy: c.OriginRoute === 'Semantic' ? 'Semantic' : 'Graph Expansion',
            Lane: 'Canon',
            EffectiveScore: roundScore4(c.Score),
            StatusAtInjection: c.Status,
            IsCanonicalAtInjection: c.Status === 'Approved',
            VisibilityOutcome: 'Allowed',
            GraphID: c.GraphID,
            OriginRoute: c.OriginRoute,
        };
        const id = await saveConceptContextItem(provider, writer, {
            AgentRunID: params.AgentRunID ?? null,
            AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
            AgentSessionID: params.AgentSessionID ?? null,
            ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
            EventType: 'Injected',
            GraphConceptID: c.ConceptID,
            Rank: i + 1,
            Similarity: clampDecimal54(c.Score),
            Details: details,
        });
        if (id) createdIds.push(id);
    }

    // 3. Withheld rows (Frozen Test #7 — visibility outcome recorded with ZERO hidden text)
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
            GraphID: w.GraphID,
            OriginRoute: w.OriginRoute,
        };
        const id = await saveConceptContextItem(provider, writer, {
            AgentRunID: params.AgentRunID ?? null,
            AgentRunStepID: params.AgentRunID ? (params.AgentRunStepID ?? null) : null,
            AgentSessionID: params.AgentSessionID ?? null,
            ConversationDetailID: params.AgentSessionID ? (params.ConversationDetailID ?? null) : null,
            EventType: 'Withheld',
            GraphConceptID: w.ConceptID,
            Rank: null,
            Similarity: clampDecimal54(w.Score),
            Details: details,
        });
        if (id) createdIds.push(id);
    }

    return createdIds;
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

    for (const link of links) {
        if (link.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER) {
            continue;
        }
        const recordId = link.RecordID.trim();
        if (!recordId) continue;

        const injected = injectedById.Get(recordId);
        if (injected) {
            if (!seenCited.Has(injected.ConceptID)) {
                seenCited.Add(injected.ConceptID);
                citedIds.push(injected.ConceptID);
            }
        } else {
            const unknownKey = recordId.toLowerCase();
            if (!seenUnknown.has(unknownKey)) {
                seenUnknown.add(unknownKey);
                unapprovedOrUnknown.push({ RecordID: recordId, DisplayName: link.DisplayName });
            }
        }
    }

    const uncitedIds = params.InjectedConcepts
        .map((c) => c.ConceptID)
        .filter((id) => !seenCited.Has(id));

    const createdContextItemIDs: string[] = [];
    const hasRunOrSession = Boolean(params.AgentRunID || params.AgentSessionID);
    const provider = params.Provider ?? Metadata.Provider;
    if (hasRunOrSession && citedIds.length > 0 && provider && provider.EntityByName(AI_AGENT_CONTEXT_ITEMS_ENTITY)) {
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
    }

    return {
        CitedConceptIDs: citedIds,
        UncitedInjectedConceptIDs: uncitedIds,
        UnapprovedOrUnknownCitations: unapprovedOrUnknown,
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
    const provider = params.Provider ?? Metadata.Provider;
    if (!provider || !provider.EntityByName(AUDIT_LOGS_ENTITY)) {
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
        row.ItemType = 'Graph Concept';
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
