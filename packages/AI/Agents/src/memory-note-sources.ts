/**
 * @fileoverview Relational note provenance helpers (`MJ: AI Agent Note Sources`) for
 * {@link MemoryManagerAgent} (Canon Wave 1, Slice 1.3):
 * - Persists relational `MJ: AI Agent Note Sources` lineage edges on consolidation
 *   (`'Consolidated From'`) and superseding (`'Supersedes'`) while preserving legacy
 *   `DerivedFromNoteIDs` compatibility.
 * - Resolves original generation-0 source notes via batched `RunView` (`ResultType: 'simple'`,
 *   `IN (...)` clauses) with visited-set cycle guard and max-depth guard, falling back to
 *   legacy `DerivedFromNoteIDs` JSON only when no relational source rows exist.
 */

import { IMetadataProvider, IRunViewProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, ToEpochMs, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AIAgentNoteCanonMemberAdapter,
    CanonMemberAdapterRegistry,
    IsInjectableNoteStatus,
    LoadCoreCanonMemberAdapters,
    MJAIAgentNoteEntity,
    MJAIAgentNoteSourceEntity,
    type CanonMemberRecord,
} from '@memberjunction/core-entities';
import { AIEngine, NoteMatchResult } from '@memberjunction/aiengine';

/** Relationship kind derived directly from the generated `MJ: AI Agent Note Sources` entity schema. */
export type NoteSourceRelationshipType = MJAIAgentNoteSourceEntity['RelationshipType'];

/**
 * Hard cap on {@link ResolveOriginalSources} BFS depth.
 * The `UUIDSet` visited guard already prevents cycles, while this depth limit prevents
 * runaway traversal if lineage chains are excessively deep.
 */
export const MAX_SOURCE_RESOLUTION_DEPTH = 10;

/**
 * Maximum IDs per `IN (...)` batch in {@link RunView} queries so lineage resolution
 * stays well below SQL Server / PostgreSQL parameter and IN-list limits.
 */
export const NOTE_SOURCE_BATCH_SIZE = 100;

/**
 * Fields needed from notes resolved by {@link ResolveOriginalSources}.
 * Used instead of full `MJAIAgentNoteEntity` for lightweight read-only resolution.
 */
export interface ResolvedNoteRecord {
    ID: string;
    ConsolidationCount: number | null;
    DerivedFromNoteIDs: string | null;
    Note: string | null;
    Type: string;
    AccessCount: number | null;
    ImportanceScore: number | null;
    AgentID: string;
    UserID: string | null;
    CompanyID: string | null;
    __mj_CreatedAt: Date;
}

/** Input parameters for {@link PersistNoteSources}. */
export interface PersistNoteSourcesParams {
    NoteID: string;
    SourceNoteIDs: ReadonlyArray<string>;
    RelationshipType: NoteSourceRelationshipType;
    MetadataProvider: IMetadataProvider;
    ContextUser: UserInfo;
    StartingSequence?: number;
}

/** Summary counters returned by {@link PersistNoteSources}. */
export interface PersistNoteSourcesResult {
    Created: number;
    Skipped: number;
    Failed: number;
}

/** Lightweight projection of an `MJ: AI Agent Note Sources` row returned by batched `RunView`. */
export interface NoteSourceEdgeRow {
    NoteID: string;
    SourceNoteID: string;
    RelationshipType: NoteSourceRelationshipType;
    Sequence: number;
}

/** Creates a `RunView` bound to `provider` when it exposes `RunView`, falling back to global `new RunView()`. */
function createRunView(provider?: IMetadataProvider): RunView {
    if (provider) {
        const candidate: Partial<IRunViewProvider> = provider;
        if (typeof candidate.RunView === 'function') {
            return RunView.FromMetadataProvider(provider);
        }
    }
    return new RunView();
}

/** Splits `items` into fixed-size chunks of at most `size`. */
function chunkArray<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

/**
 * Persists relational `MJ: AI Agent Note Sources` rows linking `NoteID` to each unique,
 * valid `SourceNoteID` (excluding self-loops and pre-existing duplicate edges).
 */
export async function PersistNoteSources(params: PersistNoteSourcesParams): Promise<PersistNoteSourcesResult> {
    const result: PersistNoteSourcesResult = { Created: 0, Skipped: 0, Failed: 0 };
    if (!IsValidUUID(params.NoteID)) {
        result.Skipped = params.SourceNoteIDs.length;
        return result;
    }

    const seen = new UUIDSet();
    const validSourceIds: string[] = [];
    for (const rawId of params.SourceNoteIDs) {
        if (!IsValidUUID(rawId) || UUIDsEqual(params.NoteID, rawId) || seen.Has(rawId)) {
            result.Skipped++;
            continue;
        }
        seen.Add(rawId);
        validSourceIds.push(rawId);
    }

    if (validSourceIds.length === 0) {
        return result;
    }

    const existingSources = await loadExistingSourceIdsForEdge(
        params.NoteID,
        params.RelationshipType,
        params.ContextUser,
        params.MetadataProvider
    );

    const startSeq = params.StartingSequence ?? 0;
    for (let i = 0; i < validSourceIds.length; i++) {
        const sourceId = validSourceIds[i];
        if (existingSources.Has(sourceId)) {
            result.Skipped++;
            continue;
        }
        try {
            const edge = await params.MetadataProvider.GetEntityObject<MJAIAgentNoteSourceEntity>(
                'MJ: AI Agent Note Sources',
                params.ContextUser
            );
            if (!edge || typeof edge.Save !== 'function') {
                result.Failed++;
                continue;
            }
            edge.NoteID = params.NoteID;
            edge.SourceNoteID = sourceId;
            edge.RelationshipType = params.RelationshipType;
            edge.Sequence = startSeq + i;

            if (await edge.Save()) {
                result.Created++;
            } else {
                result.Failed++;
                LogError(
                    `Memory Manager: Failed to save MJ: AI Agent Note Sources row (${params.NoteID} -> ${sourceId}, ${params.RelationshipType}): ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        } catch (error) {
            result.Failed++;
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`Memory Manager: Exception saving MJ: AI Agent Note Sources row (${params.NoteID} -> ${sourceId}): ${msg}`);
        }
    }

    return result;
}

/** Loads existing `SourceNoteID` values for `(NoteID, RelationshipType)` to keep persistence idempotent. */
async function loadExistingSourceIdsForEdge(
    noteId: string,
    relationshipType: NoteSourceRelationshipType,
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<UUIDSet> {
    const existing = new UUIDSet();
    try {
        const rv = createRunView(metadataProvider);
        const res = await rv.RunView<{ SourceNoteID: string }>({
            EntityName: 'MJ: AI Agent Note Sources',
            ExtraFilter: `NoteID = '${EscapeSQLString(noteId)}' AND RelationshipType = '${EscapeSQLString(relationshipType)}'`,
            Fields: ['SourceNoteID'],
            ResultType: 'simple',
        }, contextUser);
        if (!res.Success) {
            LogError(`Memory Manager: Failed querying existing MJ: AI Agent Note Sources for note ${noteId}: ${res.ErrorMessage ?? 'unknown error'}`);
        } else if (Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.SourceNoteID) {
                    existing.Add(row.SourceNoteID);
                }
            }
        }
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`Memory Manager: Exception querying existing MJ: AI Agent Note Sources for note ${noteId}: ${msg}`);
    }
    return existing;
}

/**
 * Batched `RunView` loader for `MJ: AI Agent Note Sources` rows keyed by `NoteID`.
 * Uses `ResultType: 'simple'` and `NoteID IN (...)` batches ordered by `Sequence ASC`.
 * When `relationshipTypes` is provided, only rows matching those relationship kinds are returned.
 */
export async function LoadRelationalSourcesBatch(
    noteIds: readonly string[],
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider,
    relationshipTypes?: readonly NoteSourceRelationshipType[]
): Promise<UUIDMap<NoteSourceEdgeRow[]>> {
    const byNoteId = new UUIDMap<NoteSourceEdgeRow[]>();
    const uniqueIds: string[] = [];
    const seen = new UUIDSet();

    for (const id of noteIds) {
        if (id && !seen.Has(id)) {
            seen.Add(id);
            uniqueIds.push(id);
        }
    }

    if (uniqueIds.length === 0) {
        return byNoteId;
    }

    const allowedRelationships = relationshipTypes && relationshipTypes.length > 0
        ? new Set<NoteSourceRelationshipType>(relationshipTypes)
        : null;
    const relationshipFilter = allowedRelationships
        ? ` AND RelationshipType IN (${Array.from(allowedRelationships).map(t => `'${EscapeSQLString(t)}'`).join(',')})`
        : '';

    const rv = createRunView(metadataProvider);
    for (const batch of chunkArray(uniqueIds, NOTE_SOURCE_BATCH_SIZE)) {
        const inClause = batch.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const res = await rv.RunView<NoteSourceEdgeRow>({
            EntityName: 'MJ: AI Agent Note Sources',
            ExtraFilter: `NoteID IN (${inClause})${relationshipFilter}`,
            OrderBy: 'Sequence ASC',
            Fields: ['NoteID', 'SourceNoteID', 'RelationshipType', 'Sequence'],
            ResultType: 'simple',
        }, contextUser);

        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(`Memory Manager: Failed loading MJ: AI Agent Note Sources batch: ${res.ErrorMessage ?? 'unknown error'}`);
            continue;
        }
        for (const row of res.Results) {
            if (!row.NoteID || !row.SourceNoteID) continue;
            if (allowedRelationships && !allowedRelationships.has(row.RelationshipType)) continue;
            let list = byNoteId.Get(row.NoteID);
            if (!list) {
                list = [];
                byNoteId.Set(row.NoteID, list);
            }
            list.push(row);
        }
    }

    return byNoteId;
}

/**
 * Walks consolidation lineage breadth-first to resolve generation-0 original source notes.
 *
 * Reads relational `MJ: AI Agent Note Sources` (`'Consolidated From'`) rows via batched `RunView`
 * (`ResultType: 'simple'`) first — never walking `'Supersedes'` contradiction links so revoked
 * superseded notes are not resurrected during consolidation — and falls back to legacy
 * `DerivedFromNoteIDs` JSON **only** for notes that have no `'Consolidated From'` rows.
 * Enforces both a `UUIDSet` cycle guard and {@link MAX_SOURCE_RESOLUTION_DEPTH}.
 */
export async function ResolveOriginalSources(
    noteIds: readonly string[],
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<ResolvedNoteRecord[]> {
    const originals: ResolvedNoteRecord[] = [];
    const originalIds = new UUIDSet();
    const visited = new UUIDSet();

    let currentIds: string[] = [];
    for (const id of noteIds) {
        if (id && !visited.Has(id)) {
            visited.Add(id);
            currentIds.push(id);
        }
    }

    let depth = 0;
    while (currentIds.length > 0) {
        const results = await loadResolvedNotes(currentIds, contextUser, metadataProvider);
        if (results.length === 0) {
            break;
        }

        if (depth >= MAX_SOURCE_RESOLUTION_DEPTH) {
            LogError(
                `Memory Manager: resolveOriginalSources() exceeded max depth ${MAX_SOURCE_RESOLUTION_DEPTH} — treating remaining ${results.length} notes as terminal to prevent runaway recursion`
            );
            for (const note of results) {
                pushUniqueOriginal(note, originals, originalIds);
            }
            break;
        }

        const relationalByNoteId = await LoadRelationalSourcesBatch(
            results.map(r => r.ID),
            contextUser,
            metadataProvider,
            ['Consolidated From']
        );

        currentIds = collectNextLevelSourceIds(results, relationalByNoteId, originals, originalIds, visited);
        depth++;
    }

    return originals;
}

/** Appends `note` to `originals` at most once across diamond DAGs. */
function pushUniqueOriginal(
    note: ResolvedNoteRecord,
    originals: ResolvedNoteRecord[],
    originalIds: UUIDSet
): void {
    if (note.ID && !originalIds.Has(note.ID)) {
        originalIds.Add(note.ID);
        originals.push(note);
    }
}

/** Loads a batch of notes by ID, serving cached notes from `AIEngine` and querying DB only for misses. */
async function loadResolvedNotes(
    noteIds: readonly string[],
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<ResolvedNoteRecord[]> {
    const cachedById = new UUIDMap<MJAIAgentNoteEntity>();
    const agentNotes = AIEngine.Instance?.AgentNotes ?? [];
    for (const note of agentNotes) {
        if (note.ID) {
            cachedById.Set(note.ID, note);
        }
    }

    const resolved: ResolvedNoteRecord[] = [];
    const missingIds: string[] = [];
    for (const id of noteIds) {
        const cached = cachedById.Get(id);
        if (cached) {
            resolved.push(projectResolvedNote(cached));
        } else {
            missingIds.push(id);
        }
    }

    if (missingIds.length > 0) {
        resolved.push(...(await loadResolvedNotesFromDatabase(missingIds, contextUser, metadataProvider)));
    }
    return resolved;
}

/** Projects a cached note entity into the read-only {@link ResolvedNoteRecord} shape. */
function projectResolvedNote(note: MJAIAgentNoteEntity): ResolvedNoteRecord {
    return {
        ID: note.ID,
        ConsolidationCount: note.ConsolidationCount,
        DerivedFromNoteIDs: note.DerivedFromNoteIDs,
        Note: note.Note,
        Type: note.Type,
        AccessCount: note.AccessCount,
        ImportanceScore: note.ImportanceScore,
        AgentID: note.AgentID,
        UserID: note.UserID,
        CompanyID: note.CompanyID,
        __mj_CreatedAt: note.__mj_CreatedAt,
    };
}

/** Batched `RunView` fallback for note IDs not present in the `AIEngine` cache. */
async function loadResolvedNotesFromDatabase(
    noteIds: readonly string[],
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<ResolvedNoteRecord[]> {
    const resolvedFields: Array<keyof ResolvedNoteRecord> = [
        'ID',
        'ConsolidationCount',
        'DerivedFromNoteIDs',
        'Note',
        'Type',
        'AccessCount',
        'ImportanceScore',
        'AgentID',
        'UserID',
        'CompanyID',
        '__mj_CreatedAt',
    ];
    const rv = createRunView(metadataProvider);
    const loaded: ResolvedNoteRecord[] = [];

    for (const batch of chunkArray(noteIds, NOTE_SOURCE_BATCH_SIZE)) {
        const inClause = batch.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const result = await rv.RunView<ResolvedNoteRecord>({
            EntityName: 'MJ: AI Agent Notes',
            ExtraFilter: `ID IN (${inClause})`,
            Fields: resolvedFields as string[],
            ResultType: 'simple',
        }, contextUser);

        if (result.Success && Array.isArray(result.Results)) {
            loaded.push(...result.Results);
        }
    }
    return loaded;
}

/**
 * Partitions resolved notes into terminal originals vs. next-level parent IDs.
 * Relational `MJ: AI Agent Note Sources` rows are authoritative when present;
 * legacy `DerivedFromNoteIDs` JSON is read ONLY when no relational rows exist for a note.
 */
function collectNextLevelSourceIds(
    notes: readonly ResolvedNoteRecord[],
    relationalByNoteId: UUIDMap<NoteSourceEdgeRow[]>,
    originals: ResolvedNoteRecord[],
    originalIds: UUIDSet,
    visited: UUIDSet
): string[] {
    const nextLevelIds: string[] = [];

    for (const note of notes) {
        const relationalEdges = note.ID ? relationalByNoteId.Get(note.ID) : undefined;
        if (relationalEdges && relationalEdges.length > 0) {
            for (const edge of relationalEdges) {
                if (edge.SourceNoteID && !visited.Has(edge.SourceNoteID)) {
                    visited.Add(edge.SourceNoteID);
                    nextLevelIds.push(edge.SourceNoteID);
                }
            }
            continue;
        }

        // Legacy fallback ONLY when no relational MJ: AI Agent Note Sources rows exist
        if (!note.DerivedFromNoteIDs) {
            pushUniqueOriginal(note, originals, originalIds);
            continue;
        }

        const parentIds = parseLegacyDerivedFromNoteIDs(note);
        if (parentIds === null) {
            // Malformed JSON -> treat as terminal source
            pushUniqueOriginal(note, originals, originalIds);
            continue;
        }
        if (parentIds.length === 0) {
            pushUniqueOriginal(note, originals, originalIds);
            continue;
        }

        for (const parentId of parentIds) {
            if (parentId && !visited.Has(parentId)) {
                visited.Add(parentId);
                nextLevelIds.push(parentId);
            }
        }
    }

    return nextLevelIds;
}

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

/** Parses legacy `DerivedFromNoteIDs` JSON array; returns `null` when malformed. */
function parseLegacyDerivedFromNoteIDs(note: ResolvedNoteRecord): string[] | null {
    if (!note.DerivedFromNoteIDs) {
        return [];
    }
    try {
        const parsed = JSON.parse(note.DerivedFromNoteIDs) as JsonValue;
        if (!Array.isArray(parsed)) {
            LogError(`Memory Manager: Malformed DerivedFromNoteIDs on note ${note.ID} — treating as terminal source`);
            return null;
        }
        return parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    } catch {
        LogError(`Memory Manager: Malformed DerivedFromNoteIDs on note ${note.ID} — treating as terminal source`);
        return null;
    }
}

// ============================================================================
// Two-Lane Canon/Dynamic Selection & 5-Tier Precedence Helpers (Slice 1.3)
// ============================================================================

/** Projected note fields used when formatting agent context injection text. */
export type NoteInjectionView = Partial<Pick<
    MJAIAgentNoteEntity,
    | 'Status'
    | 'Type'
    | 'Note'
    | '__mj_CreatedAt'
    | 'AgentID'
    | 'UserID'
    | 'CompanyID'
    | 'PrimaryScopeRecordID'
    | 'SecondaryScopes'
    | 'IsCanonical'
    | 'CanonApprovedByUserID'
    | 'CanonApprovedAt'
    | 'AuthorType'
>>;

/** Default number of top-K retrieval slots reserved for Lane 1 (Canon Lane) canonical notes. */
export const DEFAULT_MAX_CANON_NOTES = 2;

/** Minimum cosine similarity floor for Lane 1 canonical notes so terse rules are not starved by verbose preferences. */
export const MIN_CANON_SIMILARITY = 0.45;

/** Default minimum cosine similarity floor for Lane 2 dynamic semantic retrieval. */
export const MIN_DYNAMIC_SIMILARITY = 0.5;

/**
 * Similarity band width separating adjacent tiers in Dynamic Lane ranking (Finding 42).
 *
 * Precedence rule (derived directly from the 5-tier memory hierarchy):
 * Within a similarity band of width `DYNAMIC_PRECEDENCE_BAND` (`0.05`), a higher-precedence
 * stored note outranks a slightly more similar lower-precedence note. Each note receives a
 * single mutually exclusive tier boost (never stacking boosts across tiers):
 *   - Tier 1 / Tier 3 Canonical-approved note (via Slice 1.1 adapter): `3 * band` (+0.15)
 *   - Tier 4 Recent in-conversation `Provisional` note (< 24h):        `2 * band` (+0.10)
 *   - Tier 5 Established `AuthorType === 'User'` Active note:          `1 * band` (+0.05)
 *   - Tier 5 Established `MemoryManager` / `Agent` Active or stale Provisional (>= 24h): +0.00
 *
 * Consequently, at near-equal similarity a fresh in-conversation `Provisional` preference
 * beats an older personal `AuthorType = 'User'` note by one full band (+0.05) when slots are scarce,
 * while an unrelated provisional note outside the band does not override a much closer match.
 */
export const DYNAMIC_PRECEDENCE_BAND = 0.05;

/** Authority score boost added to adapter-approved Canonical notes in Dynamic Lane ranking (`3 * DYNAMIC_PRECEDENCE_BAND`). */
export const AUTHORITY_BOOST_CANONICAL = 3 * DYNAMIC_PRECEDENCE_BAND;

/** Authority score boost added to recently created (< 24h) `Provisional` notes in Dynamic Lane ranking (`2 * DYNAMIC_PRECEDENCE_BAND`). */
export const AUTHORITY_BOOST_RECENT_PROVISIONAL = 2 * DYNAMIC_PRECEDENCE_BAND;

/** Authority score boost added to established `AuthorType === 'User'` Active notes in Dynamic Lane ranking (`1 * DYNAMIC_PRECEDENCE_BAND`). */
export const AUTHORITY_BOOST_USER_AUTHOR = 1 * DYNAMIC_PRECEDENCE_BAND;

/** Recency window (24 hours in ms) within which `Provisional` notes receive the Tier 4 Dynamic Lane boost. */
export const PROVISIONAL_RECENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Evaluates whether a note (entity or FLS-projected view) is an approved Canon member via the
 * Slice 1.1 `AIAgentNoteCanonMemberAdapter` (D54). Never restates the approval rule here.
 */
export function IsCanonicalApprovedNote(note: CanonMemberRecord): boolean {
    return resolveAgentNoteAdapter().EvaluateSync(note).State === 'Approved';
}

/** The registered `MJ: AI Agent Notes` canon member adapter (or a fresh one when none is registered). */
function resolveAgentNoteAdapter(): AIAgentNoteCanonMemberAdapter {
    LoadCoreCanonMemberAdapters();
    const registered = CanonMemberAdapterRegistry.Instance.GetAdapter('MJ: AI Agent Notes');
    return registered instanceof AIAgentNoteCanonMemberAdapter
        ? registered
        : new AIAgentNoteCanonMemberAdapter();
}

/**
 * The fields the note adapter reads (its `RequiredFields`) that the note's own user may not read.
 * A loaded note leaves such a field not-loaded and empty, so the adapter would see no approval and
 * call an approved note unapproved; callers that act on the answer must refuse instead.
 */
export function AgentNoteCanonFieldsUnreadable(note: MJAIAgentNoteEntity): string[] {
    return resolveAgentNoteAdapter().RequiredFields.filter((field) => !note.IsFieldReadableByActiveUser(field));
}

/** Resolves bounded Lane 1 Canon slot budget from `maxNotes` and optional `maxCanonNotes`. */
export function ResolveCanonBudget(maxNotes: number, maxCanonNotes?: number): number {
    const requested = maxCanonNotes ?? DEFAULT_MAX_CANON_NOTES;
    return Math.min(Math.max(0, maxNotes), Math.max(0, requested));
}

/** True when `note.Status` is an injectable status (`Active` or `Provisional`). Unknown/null statuses are rejected. */
export function IsInjectableCandidateNote(note: MJAIAgentNoteEntity): boolean {
    return IsInjectableNoteStatus(note.Status);
}

/** True when `note` is an always-on agent-scoped canonical `Constraint` (adapter-approved `Approved` + `Type === 'Constraint'`). */
export function IsAlwaysOnAgentConstraint(note: MJAIAgentNoteEntity, agentId: string | undefined): boolean {
    return (
        IsCanonicalApprovedNote(note) &&
        note.Type === 'Constraint' &&
        Boolean(agentId) &&
        note.AgentID != null &&
        UUIDsEqual(note.AgentID, agentId)
    );
}

/** Combines always-on Constraints first, then similarity-sorted Canon notes, deduplicated and capped at `canonBudget`. */
export function DedupeAndCapCanonLane(
    alwaysOnCandidates: readonly MJAIAgentNoteEntity[],
    simCandidates: readonly NoteMatchResult[],
    canonBudget: number
): MJAIAgentNoteEntity[] {
    const selected: MJAIAgentNoteEntity[] = [];
    const seen = new UUIDSet();

    const sortedAlwaysOn = [...alwaysOnCandidates].sort((a, b) => ToEpochMs(b.__mj_CreatedAt) - ToEpochMs(a.__mj_CreatedAt));
    for (const note of sortedAlwaysOn) {
        if (selected.length >= canonBudget) break;
        if (note.ID && seen.Has(note.ID)) continue;
        if (note.ID) seen.Add(note.ID);
        selected.push(note);
    }

    const sortedSim = [...simCandidates].sort((a, b) => {
        const constraintDelta = (b.note.Type === 'Constraint' ? 1 : 0) - (a.note.Type === 'Constraint' ? 1 : 0);
        if (constraintDelta !== 0) return constraintDelta;
        return b.similarity - a.similarity;
    });
    for (const match of sortedSim) {
        if (selected.length >= canonBudget) break;
        if (match.note.ID && seen.Has(match.note.ID)) continue;
        if (match.note.ID) seen.Add(match.note.ID);
        selected.push(match.note);
    }

    return selected;
}

/**
 * Who is asking and in which conversation, for the Dynamic Lane's Tier 4 boost (Finding 61).
 */
export interface DynamicLaneContext {
    /** The current user (`GetNotesParams.userId`). A recent provisional note created for this user is in-conversation signal. */
    UserID?: string;
    /** The current conversation. A recent provisional note recorded from this conversation is in-conversation signal. */
    ConversationID?: string;
}

/**
 * True when a `Provisional` note belongs to the current exchange (Finding 61): its recorded source is the
 * current conversation, or it was created for the current user. A provisional note from another user's
 * conversation, written at agent or company scope, is not.
 */
export function IsInConversationProvisionalNote(note: MJAIAgentNoteEntity, context: DynamicLaneContext | undefined): boolean {
    if (!context) {
        return false;
    }
    if (context.ConversationID && note.SourceConversationID && UUIDsEqual(note.SourceConversationID, context.ConversationID)) {
        return true;
    }
    return Boolean(context.UserID && note.UserID && UUIDsEqual(note.UserID, context.UserID));
}

/**
 * Computes Dynamic Lane ranking score `CosineSim + TierBoost(note)` using mutually exclusive
 * tier boosts derived from {@link DYNAMIC_PRECEDENCE_BAND}:
 * - Adapter-approved Canonical note (Tier 1/3): `+0.15` (`3 * band`)
 * - Recent in-conversation `Provisional` (<24h, Tier 4, and sourced from the current conversation or created
 *   for the current user per {@link IsInConversationProvisionalNote}): `+0.10` (`2 * band`)
 * - Established `AuthorType === 'User'` Active note (Tier 5 User): `+0.05` (`1 * band`)
 * - Established `MemoryManager` / `Agent` Active, stale `Provisional` (>=24h), or another conversation's
 *   `Provisional`: `+0.00`
 */
export function ComputeDynamicAuthorityScore(
    note: MJAIAgentNoteEntity,
    cosineSim: number,
    nowMs: number,
    context?: DynamicLaneContext
): number {
    if (IsCanonicalApprovedNote(note)) {
        return cosineSim + AUTHORITY_BOOST_CANONICAL;
    }
    if (note.Status === 'Provisional' && note.__mj_CreatedAt != null) {
        const createdMs = ToEpochMs(note.__mj_CreatedAt);
        if (createdMs > 0 && nowMs - createdMs < PROVISIONAL_RECENCY_WINDOW_MS && IsInConversationProvisionalNote(note, context)) {
            return cosineSim + AUTHORITY_BOOST_RECENT_PROVISIONAL;
        }
        return cosineSim;
    }
    if (note.Status === 'Active' && note.AuthorType === 'User') {
        return cosineSim + AUTHORITY_BOOST_USER_AUTHOR;
    }
    return cosineSim;
}

/** Filters Dynamic Lane candidates against Lane 1 picks and injectable status, then sorts by authority-boosted score. */
export function PrepareDynamicLaneMatches(
    matches: readonly NoteMatchResult[],
    canonSelected: readonly MJAIAgentNoteEntity[],
    context?: DynamicLaneContext
): NoteMatchResult[] {
    const canonIds = new UUIDSet(canonSelected.map(n => n.ID).filter(Boolean));
    const nowMs = Date.now();
    return matches
        .filter(m => !(m.note.ID && canonIds.Has(m.note.ID)) && IsInjectableCandidateNote(m.note))
        .map((m, idx) => ({ match: m, idx, score: ComputeDynamicAuthorityScore(m.note, m.similarity, nowMs, context) }))
        .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
        .map(entry => entry.match);
}

/**
 * Appends the 5-tier `<memory_policy>` preamble explaining canonical behavioural rules and recency precedence.
 *
 * Per Decision D27 (`plans/complete/canon/agent-memory-sleep-and-canon.md:21`), canonical notes govern agent behaviour
 * only (definitions of terms, metrics, policies, processes, roles, and domains belong in `MJ: Graph Concepts`).
 * Relative precedence between an approved Graph Concept and a canonical note is owned by
 * `CanonContextResolver` (Slice 4.3) and is intentionally not decided here.
 */
export function AppendFiveTierMemoryPolicy(lines: string[]): void {
    lines.push('<memory_policy>');
    lines.push('Precedence (highest to lowest):');
    lines.push('1) Canonical Constraints (marked "(canonical)" with Type=Constraint) — non-negotiable');
    lines.push('   organizational rules that even the current user message cannot override');
    lines.push('2) The current user message overrides all non-constraint stored memory and preferences');
    lines.push('3) Canonical Behavioural Rules (marked "(canonical)", non-Constraint) — approved');
    lines.push('   rules for how the agent behaves (formatting, tone, confirmation, workflow habits)');
    lines.push('   that override conflicting provisional or established active notes');
    lines.push('4) Provisional notes (marked "(provisional)") are the newest in-conversation signal —');
    lines.push('   when a provisional note and an established non-canonical note (including older');
    lines.push('   personal User-authored notes) conflict on the same topic, follow the provisional');
    lines.push('   one (recency wins)');
    lines.push('5) Established non-canonical Active notes — User-authored notes override');
    lines.push('   MemoryManager-authored notes, then more specific scope (User > Company > Global),');
    lines.push('   then most recent by recorded date (shown on each note)');
    lines.push('');
    lines.push('Conflict resolution:');
    lines.push('- Higher tier always wins (1 > 2 > 3 > 4 > 5)');
    lines.push('- Within Tier 5: prefer User-authored over MemoryManager-authored, then more specific scope, then more recent');
    lines.push('- Ask clarifying question only if conflict materially affects response');
    lines.push('</memory_policy>');
    lines.push('');
}

/** Numeric rank for Tier 5 `AuthorType` precedence (`User` > `MemoryManager` > `Agent` > absent). */
function authorPrecedenceRank(authorType: NoteInjectionView['AuthorType'] | undefined): number {
    if (authorType === 'User') return 3;
    if (authorType === 'MemoryManager') return 2;
    if (authorType === 'Agent') return 1;
    return 0;
}

/** Numeric rank across the 8 MJ scope levels (plus multi-tenant secondary scopes) from most specific to global. */
function scopeSpecificityRank(note: NoteInjectionView): number {
    const hasSecondary = Boolean(note.PrimaryScopeRecordID && note.SecondaryScopes && note.SecondaryScopes !== '{}');
    if (hasSecondary) return 9;
    if (note.AgentID && note.UserID && note.CompanyID) return 8;
    if (note.AgentID && note.UserID) return 7;
    if (note.UserID && note.CompanyID) return 6;
    if (note.UserID) return 5;
    if (note.AgentID && note.CompanyID) return 4;
    if (note.CompanyID || note.PrimaryScopeRecordID) return 3;
    if (note.AgentID) return 2;
    return 1;
}

/**
 * Sorts Tier 5 established non-canonical notes by `AuthorType` (`User` > `MemoryManager` > `Agent`),
 * then 8-level scope specificity, then recency (`__mj_CreatedAt` descending).
 */
export function SortTier5EstablishedNotes(notes: readonly NoteInjectionView[]): NoteInjectionView[] {
    return notes
        .map((note, idx) => ({ note, idx }))
        .sort((a, b) => {
            const authorDelta = authorPrecedenceRank(b.note.AuthorType) - authorPrecedenceRank(a.note.AuthorType);
            if (authorDelta !== 0) return authorDelta;

            const scopeDelta = scopeSpecificityRank(b.note) - scopeSpecificityRank(a.note);
            if (scopeDelta !== 0) return scopeDelta;

            const dateDelta = ToEpochMs(b.note.__mj_CreatedAt) - ToEpochMs(a.note.__mj_CreatedAt);
            if (dateDelta !== 0) return dateDelta;

            return a.idx - b.idx;
        })
        .map(entry => entry.note);
}

/** Compact recorded date ('YYYY-MM-DD' or '') for tiebreaking contradictory notes. */
function formatNoteDate(note: NoteInjectionView): string {
    return note.__mj_CreatedAt ? new Date(note.__mj_CreatedAt).toISOString().slice(0, 10) : '';
}

/** Multi-tenant secondary scope label when present, or null to fall back to MJ scope. */
function determineSecondaryScope(note: NoteInjectionView): string | null {
    if (!note.PrimaryScopeRecordID) {
        return null;
    }
    return note.SecondaryScopes && note.SecondaryScopes !== '{}' ? 'User-specific (most specific)' : 'Company-level';
}

/** Human-readable 8-level MJ scope label for an injected note. */
function determineNoteScope(note: NoteInjectionView): string {
    if (note.AgentID && note.UserID && note.CompanyID) return 'Agent + User + Company specific';
    if (note.AgentID && note.UserID) return 'Agent + User specific';
    if (note.AgentID && note.CompanyID) return 'Agent + Company specific';
    if (note.UserID && note.CompanyID) return 'User + Company specific';
    if (note.AgentID) return 'Agent-specific';
    if (note.UserID) return 'User-specific';
    if (note.CompanyID) return 'Company-wide';
    return 'Global';
}

/** Renders one formatted note entry and its scope badge line into the injection output. */
export function AppendNoteInjectionLines(
    lines: string[],
    note: NoteInjectionView,
    provisional: boolean,
    canonical: boolean = false
): void {
    const date = formatNoteDate(note);
    const badges = `${canonical ? ' (canonical)' : ''}${provisional ? ' (provisional)' : ''}`;
    lines.push(`[${note.Type}${date ? `, ${date}` : ''}]${badges} ${note.Note}`);

    const secondaryScope = determineSecondaryScope(note);
    const scope = secondaryScope ?? determineNoteScope(note);
    if (scope) {
        lines.push(`  Scope: ${scope}`);
    }
    lines.push('');
}

