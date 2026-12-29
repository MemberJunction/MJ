/**
 * @fileoverview Structured provenance evaluation helpers for MJ's generalized Graph Engine.
 *
 * Evaluates and prunes structured JSON provenance metadata stored on `MJ: Graph Edges.Attributes`
 * when an underlying source record, external account/space grant, or shared graph permission is
 * revoked. Uses strict same-namespace `(EntityID, RecordID)` tuple matching and partial multi-source
 * pruning so independent surviving evidence tuples are preserved while withdrawn provenance is
 * cleanly removed or triggers full edge retraction.
 *
 * @module @memberjunction/core-entities
 */

import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Explicit same-namespace `(EntityID, RecordID)` field tuples — NEVER pair across namespaces. */
export const PROVENANCE_ID_KEY_PAIRS: ReadonlyArray<readonly [string, string]> = [
    ['sourceEntityId', 'sourceRecordId'],
    ['SourceEntityID', 'SourceRecordID'],
    ['provenanceEntityId', 'provenanceRecordId'],
    ['ProvenanceEntityID', 'ProvenanceRecordID'],
    ['entityId', 'recordId'],
    ['EntityID', 'RecordID'],
];

const ACCOUNT_PROVENANCE_KEYS = [
    'accountId',
    'AccountID',
    'sourceAccountId',
    'SourceAccountID',
    'inboxAccountId',
    'InboxAccountID',
] as const;

const GRAPH_PROVENANCE_KEYS = [
    'graphId',
    'GraphID',
    'sourceGraphId',
    'SourceGraphID',
    'provenanceGraphId',
    'ProvenanceGraphID',
] as const;

const CONCEPT_PROVENANCE_KEYS = [
    'conceptId',
    'ConceptID',
    'sourceConceptId',
    'SourceConceptID',
] as const;

const NESTED_OBJECT_PROVENANCE_KEYS = ['provenance', 'source'] as const;
const NESTED_ARRAY_PROVENANCE_KEYS = ['sources', 'provenanceRecords', 'evidence', 'records'] as const;

/** Criteria describing which provenance tuples are being retracted/revoked. */
export interface StructuredProvenanceCriteria {
    readonly SourceEntityID: string | null;
    readonly SourceRecordID: string | null;
    readonly RevokedAccountID: string | null;
    readonly RevokedGraphID: string | null;
    readonly RevokedConceptIDs: UUIDSet;
    readonly ConceptsEntityID: string | null;
    readonly GraphsEntityID: string;
}

/** Result of evaluating structured provenance tuples on a single edge's `Attributes` JSON. */
export interface StructuredProvenanceRemovalOutcome {
    readonly Action: 'none' | 'delete' | 'update';
    readonly UpdatedAttributesJSON?: string;
}

/** Result of pruning provenance tuples from a single provenance object node. */
export interface PrunedProvenanceObjectOutcome {
    readonly Valid: boolean;
    readonly Matched: boolean;
    readonly RemainingTupleCount: number;
    readonly Updated: Record<string, unknown>;
}

/**
 * Extracts every account/space identifier referenced inside structured edge `Attributes` JSON
 * so callers can verify live account access during revocation reconciliation.
 */
export function ExtractAllProvenanceAccountIds(attributesJson: string | null | undefined): string[] {
    if (!attributesJson || !attributesJson.trim()) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(attributesJson);
    } catch {
        return [];
    }
    const found = new Set<string>();
    const scanObj = (val: unknown): void => {
        if (!val || typeof val !== 'object') {
            return;
        }
        if (Array.isArray(val)) {
            for (const item of val) {
                scanObj(item);
            }
            return;
        }
        const obj = val as Record<string, unknown>;
        for (const k of ACCOUNT_PROVENANCE_KEYS) {
            const v = obj[k];
            if (typeof v === 'string' && v.trim()) {
                found.add(v.trim());
            }
        }
        for (const nested of [...NESTED_OBJECT_PROVENANCE_KEYS, ...NESTED_ARRAY_PROVENANCE_KEYS]) {
            if (obj[nested] !== undefined) {
                scanObj(obj[nested]);
            }
        }
    };
    scanObj(parsed);
    return Array.from(found);
}

/**
 * Evaluates every independent provenance tuple inside a single object individually:
 * - each `[entityKey, recordKey]` pair in {@link PROVENANCE_ID_KEY_PAIRS} is checked independently;
 * - each single-ID provenance key (`accountId`, `graphId`, `conceptId`) is checked independently.
 * Sibling independent tuples in the same object survive when another tuple is withdrawn.
 */
export function PruneObjectProvenanceTuples(
    entry: unknown,
    criteria: StructuredProvenanceCriteria,
): PrunedProvenanceObjectOutcome {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { Valid: false, Matched: false, RemainingTupleCount: 0, Updated: {} };
    }
    const obj = entry as Record<string, unknown>;
    const updated: Record<string, unknown> = { ...obj };
    const counts = { TotalValidBefore: 0, RemainingTuples: 0, Matched: false };

    pruneEntityRecordPairs(obj, updated, criteria, counts);
    pruneSingleIdKeys(obj, updated, ACCOUNT_PROVENANCE_KEYS, (id) =>
        Boolean(criteria.RevokedAccountID && UUIDsEqual(id, criteria.RevokedAccountID)), counts);
    pruneSingleIdKeys(obj, updated, GRAPH_PROVENANCE_KEYS, (id) =>
        Boolean(criteria.RevokedGraphID && UUIDsEqual(id, criteria.RevokedGraphID)), counts);
    pruneSingleIdKeys(obj, updated, CONCEPT_PROVENANCE_KEYS, (id) =>
        Boolean(criteria.RevokedGraphID && criteria.RevokedConceptIDs.Has(id)), counts);

    return {
        Valid: counts.TotalValidBefore > 0,
        Matched: counts.Matched,
        RemainingTupleCount: counts.RemainingTuples,
        Updated: updated,
    };
}

function pruneEntityRecordPairs(
    obj: Record<string, unknown>,
    updated: Record<string, unknown>,
    criteria: StructuredProvenanceCriteria,
    counts: { TotalValidBefore: number; RemainingTuples: number; Matched: boolean },
): void {
    const targetRecLower = criteria.SourceRecordID?.trim().toLowerCase() ?? null;
    for (const [entKey, recKey] of PROVENANCE_ID_KEY_PAIRS) {
        const rawEnt = obj[entKey];
        const rawRec = obj[recKey];
        if (typeof rawEnt !== 'string' || !rawEnt.trim() || typeof rawRec !== 'string' || !rawRec.trim()) {
            continue;
        }
        counts.TotalValidBefore++;
        const entId = rawEnt.trim();
        const recId = rawRec.trim();
        const matchesSource = Boolean(
            criteria.SourceEntityID &&
                targetRecLower &&
                UUIDsEqual(entId, criteria.SourceEntityID) &&
                recId.toLowerCase() === targetRecLower,
        );
        const matchesGraph = Boolean(
            criteria.RevokedGraphID &&
                ((UUIDsEqual(entId, criteria.GraphsEntityID) && UUIDsEqual(recId, criteria.RevokedGraphID)) ||
                    (criteria.ConceptsEntityID &&
                        UUIDsEqual(entId, criteria.ConceptsEntityID) &&
                        criteria.RevokedConceptIDs.Has(recId))),
        );
        if (matchesSource || matchesGraph) {
            counts.Matched = true;
            delete updated[entKey];
            delete updated[recKey];
        } else {
            counts.RemainingTuples++;
        }
    }
}

function pruneSingleIdKeys(
    obj: Record<string, unknown>,
    updated: Record<string, unknown>,
    keys: readonly string[],
    isRevoked: (id: string) => boolean,
    counts: { TotalValidBefore: number; RemainingTuples: number; Matched: boolean },
): void {
    for (const key of keys) {
        const raw = obj[key];
        if (typeof raw !== 'string' || !raw.trim()) {
            continue;
        }
        counts.TotalValidBefore++;
        if (isRevoked(raw.trim())) {
            counts.Matched = true;
            delete updated[key];
        } else {
            counts.RemainingTuples++;
        }
    }
}

/**
 * Evaluates a graph edge's `Attributes` JSON against revocation `criteria` and determines whether
 * the edge is untouched (`'none'`), has partial provenance pruned (`'update'`), or has zero
 * surviving provenance and must be deleted (`'delete'`).
 */
export function EvaluateStructuredEdgeProvenanceRemoval(
    attributesJson: string | null | undefined,
    criteria: StructuredProvenanceCriteria,
): StructuredProvenanceRemovalOutcome {
    if (!attributesJson || !attributesJson.trim()) {
        return { Action: 'none' };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(attributesJson);
    } catch {
        return { Action: 'none' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Action: 'none' };
    }
    const root = parsed as Record<string, unknown>;
    const rootEval = PruneObjectProvenanceTuples(root, criteria);
    const updatedRoot: Record<string, unknown> = { ...rootEval.Updated };
    let matchedAny = rootEval.Matched;
    let totalValidRemaining = rootEval.RemainingTupleCount;

    for (const nestedKey of NESTED_OBJECT_PROVENANCE_KEYS) {
        const nested = root[nestedKey];
        if (nested === undefined) {
            continue;
        }
        const evalRes = PruneObjectProvenanceTuples(nested, criteria);
        if (!evalRes.Valid) {
            delete updatedRoot[nestedKey];
            continue;
        }
        if (evalRes.Matched) {
            matchedAny = true;
        }
        if (evalRes.RemainingTupleCount > 0) {
            updatedRoot[nestedKey] = evalRes.Updated;
            totalValidRemaining += evalRes.RemainingTupleCount;
        } else {
            delete updatedRoot[nestedKey];
        }
    }

    for (const arrKey of NESTED_ARRAY_PROVENANCE_KEYS) {
        const arr = root[arrKey];
        if (!Array.isArray(arr)) {
            continue;
        }
        const kept: Record<string, unknown>[] = [];
        for (const item of arr) {
            const evalRes = PruneObjectProvenanceTuples(item, criteria);
            if (!evalRes.Valid) {
                continue;
            }
            if (evalRes.Matched) {
                matchedAny = true;
            }
            if (evalRes.RemainingTupleCount > 0) {
                kept.push(evalRes.Updated);
                totalValidRemaining += evalRes.RemainingTupleCount;
            }
        }
        updatedRoot[arrKey] = kept;
    }

    if (!matchedAny) {
        return { Action: 'none' };
    }
    if (totalValidRemaining > 0) {
        return { Action: 'update', UpdatedAttributesJSON: JSON.stringify(updatedRoot) };
    }
    return { Action: 'delete' };
}
