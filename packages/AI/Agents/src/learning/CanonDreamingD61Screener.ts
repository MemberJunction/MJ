/**
 * @fileoverview Chunked batched D61 note-pair pre-screening, content-hash mutation detection, and
 * full-precision keyset cursor helpers for {@link CanonDreamingCycleService}
 * (Astra R5-H6/H7/H8, R6-H7/M2/M3; Opus R5-H1/H2/M2, R6-H1).
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import {
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import {
    EvaluateD61ProposalPolicy,
    HasProposalLedgerEntity,
    ResolveCanonProposalScoringInput,
    type CanonProposalSourceInput,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    DreamSynthesizedCandidate,
    DreamingSamplePair,
    DreamingScanKeysetCursor,
    NoteSampleRow,
} from './CanonDreamingCycleTypes';

const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';
const USERS_ENTITY = 'MJ: Users';
const BATCH_ID_CHUNK_SIZE = 50; // Keeps SQL IN (...) predicates bounded and index-friendly across SQL Server & PostgreSQL
const MAX_TRACKED_NOTE_CONTENT_HASHES = 2000; // Caps per-note semantic hash table in V4 tag (~34 KB max in NVARCHAR(MAX)) to prevent metadata-only save re-billing (Opus R6-H1 / Astra R6-M2)
export const MAX_DREAMING_SAMPLE_ATTEMPTS = 3; // Stops infinite re-billing of permanently failing note pairs after 3 attempts (Opus R7-M4)
const DREAMING_SEMANTIC_NOTE_FIELDS = new Set([
    'note',
    'type',
    'status',
    'sourceconversationid',
    'agentid',
    'userid',
    'companyid',
    'primaryscopeentityid',
    'primaryscoperecordid',
    'secondaryscopes',
]);

function canonicalizeSecondaryScopesForHash(raw: string | null | undefined): string {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed || trimmed === '{}') return '';
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const entries = Object.entries(parsed as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
            return entries.length > 0 ? JSON.stringify(Object.fromEntries(entries)) : '';
        }
    } catch { /* Preserve raw non-empty string so malformed changes invalidate hashes. */ }
    return trimmed;
}

/** Deterministic canonical visibility-scope key across all 6 note scope columns (Astra R10-M3). */
export function NormalizeDreamingNoteScopeKey(
    note: Pick<NoteSampleRow, 'AgentID' | 'UserID' | 'CompanyID' | 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>,
    includeAgentId = true,
): string {
    const parts: string[] = [];
    const add = (p: string, v: string | null | undefined): void => { const t = v?.trim(); if (t) parts.push(`${p}=${NormalizeUUID(t)}`); };
    if (includeAgentId) add('a', note.AgentID);
    add('u', note.UserID); add('c', note.CompanyID);
    add('pe', note.PrimaryScopeEntityID); add('pr', note.PrimaryScopeRecordID);
    const ss = canonicalizeSecondaryScopesForHash(note.SecondaryScopes);
    if (ss) parts.push(`ss=${ss}`);
    return parts.join('|');
}

function computeLegacyBaseDreamingNoteHash(note: Pick<NoteSampleRow, 'Type' | 'Status' | 'SourceConversationID' | 'Note'>): string {
    return crypto.createHash('sha256').update(`${note.Type ?? ''}\0${note.Status ?? ''}\0${note.SourceConversationID ?? ''}\0${(note.Note ?? '').trim()}`).digest('hex').slice(0, 8);
}

/** Deterministic 8-hex semantic content+scope hash over dreaming-relevant note fields (Astra R10-M3). */
export function ComputeDreamingNoteContentHash(
    note: Pick<NoteSampleRow, 'Type' | 'Status' | 'SourceConversationID' | 'Note' | 'AgentID' | 'UserID' | 'CompanyID' | 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>,
): string {
    const base = `${note.Type ?? ''}\0${note.Status ?? ''}\0${note.SourceConversationID ?? ''}\0${(note.Note ?? '').trim()}`;
    const scope = NormalizeDreamingNoteScopeKey(note, true);
    return crypto.createHash('sha256').update(scope ? `${base}\0S|${scope}` : base).digest('hex').slice(0, 8);
}

function doesPriorHashMatchDreamingNote(priorHash: string, note: NoteSampleRow): boolean {
    if (priorHash === ComputeDreamingNoteContentHash(note)) return true;
    return NormalizeDreamingNoteScopeKey(note, false).length === 0 && priorHash === computeLegacyBaseDreamingNoteHash(note);
}

/** Computes a compact 8-hex key for a note ID in V4 `nh:` checkpoints. */
export function ShortDreamingNoteKey(noteId: string): string {
    return crypto.createHash('sha256').update(noteId.trim().toLowerCase()).digest('hex').slice(0, 8);
}

/** Serializes a note semantic content-hash map (`k1:h1,k2:h2`) bounded to the most recent entries. */
export function FormatNoteContentHashes(map: ReadonlyMap<string, string> | undefined): string {
    if (!map || map.size === 0) {
        return '';
    }
    const entries = Array.from(map.entries());
    const bounded =
        entries.length > MAX_TRACKED_NOTE_CONTENT_HASHES
            ? entries.slice(entries.length - MAX_TRACKED_NOTE_CONTENT_HASHES)
            : entries;
    return bounded.map(([k, h]) => `${k}:${h}`).join(',');
}

/** Parses a V4 `nh:` segment (`k1:h1,k2:h2`) into a Map<noteKey8, contentHash8>. */
export function ParseNoteContentHashes(raw: string | null | undefined): Map<string, string> {
    const out = new Map<string, string>();
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) {
        return out;
    }
    for (const pair of trimmed.split(',')) {
        const colon = pair.indexOf(':');
        if (colon <= 0 || colon >= pair.length - 1) {
            continue;
        }
        const k = pair.slice(0, colon).trim();
        const h = pair.slice(colon + 1).trim();
        if (/^[0-9a-f]{8}$/.test(k) && /^[0-9a-f]{8}$/.test(h)) {
            out.set(k, h);
        }
    }
    return out;
}

/** Merges newly scanned notes' semantic content hashes onto `prior` with LRU recency capping. */
export function MergeNoteContentHashes(
    prior: ReadonlyMap<string, string> | undefined,
    notes: readonly NoteSampleRow[],
): Map<string, string> {
    const merged = new Map<string, string>(prior ?? []);
    for (const note of notes) {
        if (!note.ID?.trim()) continue;
        const key = ShortDreamingNoteKey(note.ID);
        const hash = ComputeDreamingNoteContentHash(note);
        merged.delete(key);
        merged.set(key, hash);
    }
    while (merged.size > MAX_TRACKED_NOTE_CONTENT_HASHES) {
        const oldestKey = merged.keys().next().value;
        if (oldestKey === undefined) break;
        merged.delete(oldestKey);
    }
    return merged;
}

/**
 * Formats per-sample failure attempt counts (`fa:` segment: `sig1:1,sig2:2`).
 * Astra R15-M19: Never silently truncates below the active live pair window so every failing
 * signature retains its attempt count and quarantines cleanly after `MAX_DREAMING_SAMPLE_ATTEMPTS`.
 */
export function FormatFailedSampleAttempts(map: ReadonlyMap<string, number> | undefined): string {
    if (!map || map.size === 0) return '';
    const entries = Array.from(map.entries()).filter(([k, v]) => /^[0-9a-f]{8,12}$/.test(k) && v > 0);
    return entries.map(([k, v]) => `${k}:${v}`).join(',');
}

/** Parses a V4 `fa:` segment (`sig1:1,sig2:2`) into a Map<sampleSig, attemptCount>. */
export function ParseFailedSampleAttempts(raw: string | null | undefined): Map<string, number> {
    const out = new Map<string, number>();
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return out;
    for (const pair of trimmed.split(',')) {
        const colon = pair.indexOf(':');
        if (colon <= 0 || colon >= pair.length - 1) continue;
        const k = pair.slice(0, colon).trim();
        const count = Number.parseInt(pair.slice(colon + 1).trim(), 10);
        if (/^[0-9a-f]{8,12}$/.test(k) && Number.isInteger(count) && count > 0) {
            out.set(k, count);
        }
    }
    return out;
}

/** Filters candidate mutated notes to ONLY those whose semantic content hash differs from `priorHashes` (skips metadata-only saves like Memory Manager ImportanceScore decay). */
export function FilterSemanticallyMutatedNotes<T extends NoteSampleRow>(
    notes: readonly T[],
    priorHashes: ReadonlyMap<string, string> | undefined,
): T[] {
    if (!priorHashes || priorHashes.size === 0) {
        return [...notes];
    }
    return notes.filter((n) => {
        const key = ShortDreamingNoteKey(n.ID);
        const priorHash = priorHashes.get(key);
        if (!priorHash) return true;
        return !doesPriorHashMatchDreamingNote(priorHash, n);
    });
}

/**
 * Returns `true` when `raw` declares any non-empty `SecondaryScopes` restriction (Astra R8-H3).
 * Empty strings, `null`, and empty JSON objects (`{}`) are unscoped; malformed non-empty strings
 * fail closed (`true`) so restricted notes can never leak into unscoped dreaming or replacements.
 */
export function HasNonEmptySecondaryScopes(raw: string | null | undefined): boolean {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed === '{}') return false;
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return Object.keys(parsed as Record<string, unknown>).length > 0;
        }
        return true;
    } catch {
        return true;
    }
}

function recordChangeTouchesSemanticNoteField(changesJson: string | null | undefined): boolean {
    if (!changesJson || !changesJson.trim()) return true;
    try {
        const parsed = JSON.parse(changesJson) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
        const keys = Object.keys(parsed);
        if (keys.length === 0) return true;
        return keys.some((k) => DREAMING_SEMANTIC_NOTE_FIELDS.has(k.trim().toLowerCase()));
    } catch {
        return true;
    }
}

/**
 * Extended semantic-mutation filter (Astra R7-M5): for notes whose hash was evicted past the 2,000-entry
 * V4 LRU cache, consults `MJ: Record Changes` since `sinceIso` (when available) so metadata-only saves
 * (`ImportanceScore`/`ProtectionTier`/`Comments`) still produce $0 spend instead of re-billing.
 */
export async function FilterSemanticallyMutatedNotesWithRecordChanges<T extends NoteSampleRow>(params: {
    readonly Notes: readonly T[];
    readonly PriorHashes: ReadonlyMap<string, string> | undefined;
    readonly SinceIso: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<T[]> {
    const out: T[] = [];
    const missingHashNotes: T[] = [];
    for (const n of params.Notes) {
        const priorHash = params.PriorHashes?.get(ShortDreamingNoteKey(n.ID));
        if (priorHash) {
            if (!doesPriorHashMatchDreamingNote(priorHash, n)) out.push(n);
        } else {
            missingHashNotes.push(n);
        }
    }
    if (missingHashNotes.length === 0) {
        return out;
    }
    const notesEntity = params.Provider.EntityByName?.(AGENT_NOTES_ENTITY);
    const hasRecordChanges = Boolean(params.Provider.EntityByName?.(RECORD_CHANGES_ENTITY));
    if (!notesEntity?.ID || !hasRecordChanges || !params.SinceIso) {
        return [...out, ...missingHashNotes];
    }
    try {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(params.Provider);
        const readUser = systemUser ?? params.ContextUser;
        const rv = RunView.FromMetadataProvider(params.Provider);
        const changesByNoteId = new Map<string, Array<{ ChangesJSON?: string | null }>>();
        const noteIds = missingHashNotes.map((n) => n.ID);
        for (let i = 0; i < noteIds.length; i += BATCH_ID_CHUNK_SIZE) {
            const chunk = noteIds.slice(i, i + BATCH_ID_CHUNK_SIZE);
            // Astra R8-M4 / Opus R8-M3: Both SQL Server and PostgreSQL write RecordID as `ID|<uuid>`,
            // so match both bare UUID and `id|<uuid>` case-insensitively and strip the prefix on read.
            const inList = chunk
                .flatMap((id) => {
                    const norm = EscapeSQLString(NormalizeUUID(id).toLowerCase());
                    return [`'${norm}'`, `'id|${norm}'`];
                })
                .join(', ');
            const res = await rv.RunView<{ RecordID?: string | null; ChangesJSON?: string | null }>(
                {
                    EntityName: RECORD_CHANGES_ENTITY,
                    Fields: ['RecordID', 'ChangesJSON'],
                    ExtraFilter:
                        `[EntityID] = '${EscapeSQLString(notesEntity.ID)}' AND [Type] = 'Update'` +
                        ` AND LOWER([RecordID]) IN (${inList}) AND [ChangedAt] >= '${EscapeSQLString(params.SinceIso)}'`,
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                readUser,
            );
            if (!res.Success) {
                return [...out, ...missingHashNotes];
            }
            for (const row of res.Results ?? []) {
                const rawRecId = row.RecordID?.trim() ?? '';
                const bareId = rawRecId.toLowerCase().startsWith('id|') ? rawRecId.slice(3).trim() : rawRecId;
                if (!bareId) {
                    continue;
                }
                const norm = NormalizeUUID(bareId);
                const list = changesByNoteId.get(norm) ?? [];
                list.push(row);
                changesByNoteId.set(norm, list);
            }
        }
        for (const n of missingHashNotes) {
            const rows = changesByNoteId.get(NormalizeUUID(n.ID));
            if (!rows || rows.length === 0 || rows.some((r) => recordChangeTouchesSemanticNoteField(r.ChangesJSON))) {
                out.push(n);
            }
        }
        return out;
    } catch {
        return [...out, ...missingHashNotes];
    }
}

/**
 * Drops unchanged same-millisecond boundary rows when PostgreSQL `TIMESTAMPTZ` -> JS `Date`
 * loses sub-millisecond precision (Astra R7-M6): a note re-edited within the same millisecond
 * has a DIFFERENT semantic hash and is RETAINED, while an already-covered unchanged note is dropped.
 */
export function RetainUnseenOrChangedSameMsRows<
    T extends NoteSampleRow & { readonly __mj_UpdatedAt?: Date | string | null },
>(
    rows: readonly T[],
    cursor: DreamingScanKeysetCursor | null,
    priorHashes: ReadonlyMap<string, string> | undefined,
): T[] {
    if (!cursor) return [...rows];
    const cursorMs = new Date(cursor.CreatedAtIso).getTime();
    if (!Number.isFinite(cursorMs)) return [...rows];
    const coveredIds = new UUIDSet([cursor.ID, ...(cursor.SameMsIDs ?? [])]);
    return rows.filter((row) => {
        if (!coveredIds.Has(row.ID)) return true;
        const rowIso = NormalizeCursorTimestampString(row.__mj_UpdatedAt);
        const rowMs = rowIso ? new Date(rowIso).getTime() : NaN;
        if (!Number.isFinite(rowMs) || rowMs > cursorMs) return true;
        const priorHash = priorHashes?.get(ShortDreamingNoteKey(row.ID));
        return Boolean(priorHash && !doesPriorHashMatchDreamingNote(priorHash, row));
    });
}

/** True when `next` strictly advances past `prev` in timestamp, ID, or covered `SameMsIDs` (Astra R6-H7). */
export function DidScanCursorAdvance(
    next: DreamingScanKeysetCursor | null,
    prev: DreamingScanKeysetCursor | null,
): boolean {
    if (!next) {
        return false;
    }
    if (!prev) {
        return true;
    }
    if (CompareScanCursors(next, prev) > 0) {
        return true;
    }
    const msNext = new Date(next.CreatedAtIso).getTime();
    const msPrev = new Date(prev.CreatedAtIso).getTime();
    if (msNext !== msPrev) {
        return false;
    }
    const prevIds = new UUIDSet([prev.ID, ...(prev.SameMsIDs ?? [])]);
    const nextIds = [next.ID, ...(next.SameMsIDs ?? [])];
    return nextIds.some((id) => !prevIds.Has(id));
}

/** Encodes a keyset cursor token (`iso~id` or `iso~id;extra1;extra2`) for checkpoint tags. */
export function FormatDreamingScanCursor(cursor: DreamingScanKeysetCursor | null): string {
    if (!cursor || !cursor.CreatedAtIso || !cursor.ID) {
        return '';
    }
    const extras = (cursor.SameMsIDs ?? []).filter(
        (eid) => eid.trim().length > 0 && !UUIDsEqual(eid, cursor.ID),
    );
    return extras.length > 0
        ? `${cursor.CreatedAtIso}~${cursor.ID};${extras.join(';')}`
        : `${cursor.CreatedAtIso}~${cursor.ID}`;
}

/** Parses an encoded keyset cursor token (`iso~id[;extra...]`) safely. */
export function ParseDreamingScanCursor(raw: string | null | undefined): DreamingScanKeysetCursor | null {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) {
        return null;
    }
    const tildeIdx = trimmed.indexOf('~');
    if (tildeIdx <= 0 || tildeIdx >= trimmed.length - 1) {
        return null;
    }
    const iso = trimmed.slice(0, tildeIdx).trim();
    const idPart = trimmed.slice(tildeIdx + 1).trim();
    if (!iso || !idPart || Number.isNaN(new Date(iso).getTime())) {
        return null;
    }
    const parts = idPart.split(';').map((p) => p.trim()).filter((p) => p.length > 0);
    if (parts.length === 0) {
        return null;
    }
    return {
        CreatedAtIso: iso,
        ID: parts[0],
        ...(parts.length > 1 ? { SameMsIDs: parts } : {}),
    };
}

/**
 * Normalizes a SQL timestamp value while preserving full sub-millisecond precision (`DATETIMEOFFSET(7)`
 * / `TIMESTAMPTZ`) whenever `rawDate` arrives as a string (Opus R5-H2).
 */
export function NormalizeCursorTimestampString(rawDate: Date | string | null | undefined): string | null {
    if (!rawDate) {
        return null;
    }
    if (typeof rawDate === 'string') {
        const trimmed = rawDate.trim();
        if (!trimmed) {
            return null;
        }
        const parsed = new Date(trimmed);
        if (Number.isNaN(parsed.getTime())) {
            return null;
        }
        return trimmed;
    }
    if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
        return rawDate.toISOString();
    }
    return null;
}

/**
 * Extracts a keyset cursor from the last row in an ascending-ordered page, preserving full
 * timestamp precision AND capturing all row IDs sharing that millisecond floor (`SameMsIDs`) so
 * JS `Date` millisecond truncation against `DATETIMEOFFSET(7)` never re-emits covered rows
 * (Opus R5-H2).
 */
export function ExtractBoundaryCursorFromRows(
    rows: ReadonlyArray<{ ID?: string; __mj_CreatedAt?: Date | string | null; __mj_UpdatedAt?: Date | string | null }>,
    dateField: '__mj_CreatedAt' | '__mj_UpdatedAt' = '__mj_CreatedAt',
): DreamingScanKeysetCursor | null {
    if (rows.length === 0) {
        return null;
    }
    const last = rows[rows.length - 1];
    const iso = NormalizeCursorTimestampString(last[dateField]);
    const id = last.ID?.trim() ?? '';
    if (!iso || !id) {
        return null;
    }
    const lastMs = new Date(iso).getTime();
    const sameMsIds: string[] = [];
    const seen = new UUIDSet();
    for (const row of rows) {
        const rid = row.ID?.trim() ?? '';
        const rIso = NormalizeCursorTimestampString(row[dateField]);
        if (!rid || !rIso) {
            continue;
        }
        if (new Date(rIso).getTime() === lastMs && !seen.Has(rid)) {
            seen.Add(rid);
            sameMsIds.push(rid);
        }
    }
    if (!seen.Has(id)) {
        sameMsIds.push(id);
    }
    return { CreatedAtIso: iso, ID: id, SameMsIDs: sameMsIds };
}

/** Extracts the maximum cursor (ordered by timestamp ASC, ID ASC) across an arbitrary row array. */
export function ExtractMaxCursorFromRows(
    rows: ReadonlyArray<{ ID?: string; __mj_CreatedAt?: Date | string | null; __mj_UpdatedAt?: Date | string | null }>,
    dateField: '__mj_CreatedAt' | '__mj_UpdatedAt',
): DreamingScanKeysetCursor | null {
    let bestRow: { iso: string; ms: number; id: string } | null = null;
    const valid: Array<{ iso: string; ms: number; id: string }> = [];
    for (const row of rows) {
        const id = row.ID?.trim() ?? '';
        const iso = NormalizeCursorTimestampString(row[dateField]);
        if (!id || !iso) {
            continue;
        }
        const ms = new Date(iso).getTime();
        const entry = { iso, ms, id };
        valid.push(entry);
        if (
            !bestRow ||
            ms > bestRow.ms ||
            (ms === bestRow.ms &&
                (iso > bestRow.iso || (iso === bestRow.iso && id.toLowerCase() > bestRow.id.toLowerCase())))
        ) {
            bestRow = entry;
        }
    }
    if (!bestRow) {
        return null;
    }
    const sameMsIds: string[] = [];
    const seen = new UUIDSet();
    for (const entry of valid) {
        if (entry.ms === bestRow.ms && !seen.Has(entry.id)) {
            seen.Add(entry.id);
            sameMsIds.push(entry.id);
        }
    }
    return { CreatedAtIso: bestRow.iso, ID: bestRow.id, SameMsIDs: sameMsIds };
}

/**
 * Builds a strict keyset-after SQL clause immune to JS Date sub-ms truncation (Opus R5-H2) while
 * still allowing the SAME record ID to reappear at any later millisecond on mutable timestamp
 * columns (`__mj_UpdatedAt` — repeated edits to the same note!).
 */
export function BuildKeysetAfterClause(
    cursor: DreamingScanKeysetCursor | null,
    columnName: '__mj_CreatedAt' | '__mj_UpdatedAt' = '__mj_CreatedAt',
): string {
    if (!cursor) {
        return '';
    }
    const iso = EscapeSQLString(cursor.CreatedAtIso);
    const id = EscapeSQLString(cursor.ID);
    // Astra R6-M3: When the cursor carries >3 fractional second digits (lossless DATETIMEOFFSET(7)/TIMESTAMPTZ
    // string, NOT truncated to 3-digit ms by JS Date.toISOString()), exact keyset comparison distinguishes
    // sub-millisecond edits to the SAME note (e.g. .0009000Z after .0001000Z) without excluding its ID!
    const hasSubMsPrecision = /\.\d{4,}(?:Z|[+-]\d{2}:?\d{2})?$/i.test(cursor.CreatedAtIso);
    if (hasSubMsPrecision) {
        return ` AND ([${columnName}] > '${iso}' OR ([${columnName}] = '${iso}' AND [ID] > '${id}'))`;
    }
    const excludeIds = new UUIDSet([cursor.ID, ...(cursor.SameMsIDs ?? [])]);
    const notInList = Array.from(excludeIds)
        .map((eid) => `'${EscapeSQLString(eid)}'`)
        .join(', ');
    if (notInList.length === 0) {
        return ` AND ([${columnName}] > '${iso}' OR ([${columnName}] = '${iso}' AND [ID] > '${id}'))`;
    }
    const cursorMs = new Date(cursor.CreatedAtIso).getTime();
    if (!Number.isFinite(cursorMs)) {
        return ` AND ([${columnName}] > '${iso}' OR ([${columnName}] = '${iso}' AND [ID] > '${id}')) AND [ID] NOT IN (${notInList})`;
    }
    const nextMsIso = EscapeSQLString(new Date(cursorMs + 1).toISOString());
    // Astra R7-M6: On mutable `__mj_UpdatedAt` with ms-truncated JS Date cursors (e.g. PostgreSQL
    // TIMESTAMPTZ), include `>= iso` so a genuine 2nd edit to the same note within 1 ms is returned
    // and checked against its semantic hash by RetainUnseenOrChangedSameMsRows instead of dropped in SQL.
    if (columnName === '__mj_UpdatedAt') {
        return ` AND [${columnName}] >= '${iso}'`;
    }
    return (
        ` AND ([${columnName}] >= '${nextMsIso}'` +
        ` OR (([${columnName}] > '${iso}' OR ([${columnName}] = '${iso}' AND [ID] > '${id}')) AND [ID] NOT IN (${notInList})))`
    );
}

/** Builds a keyset at-or-before SQL clause for overlap anchors & mutation bounds. */
export function BuildKeysetAtOrBeforeClause(
    cursor: DreamingScanKeysetCursor,
    columnName: '__mj_CreatedAt' | '__mj_UpdatedAt' = '__mj_CreatedAt',
): string {
    const iso = EscapeSQLString(cursor.CreatedAtIso);
    const id = EscapeSQLString(cursor.ID);
    const sameIds = new UUIDSet([cursor.ID, ...(cursor.SameMsIDs ?? [])]);
    const inList = Array.from(sameIds)
        .map((eid) => `'${EscapeSQLString(eid)}'`)
        .join(', ');
    const sameIdClause = inList.length > 0 ? ` OR [ID] IN (${inList})` : '';
    return ` AND ([${columnName}] < '${iso}' OR ([${columnName}] = '${iso}' AND [ID] <= '${id}')${sameIdClause})`;
}

/** Compares two cursors in `(timestamp, ID)` order with full-precision string tiebreaking. */
export function CompareScanCursors(
    a: DreamingScanKeysetCursor | null,
    b: DreamingScanKeysetCursor | null,
): number {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const msA = new Date(a.CreatedAtIso).getTime();
    const msB = new Date(b.CreatedAtIso).getTime();
    if (msA !== msB) {
        return msA < msB ? -1 : 1;
    }
    if (a.CreatedAtIso !== b.CreatedAtIso) {
        return a.CreatedAtIso < b.CreatedAtIso ? -1 : 1;
    }
    return a.ID.toLowerCase().localeCompare(b.ID.toLowerCase());
}

/** Returns the later of two scan cursors, merging `SameMsIDs` when timestamps share a millisecond. */
export function MaxScanCursor(
    a: DreamingScanKeysetCursor | null,
    b: DreamingScanKeysetCursor | null,
): DreamingScanKeysetCursor | null {
    if (!a) return b;
    if (!b) return a;
    const cmp = CompareScanCursors(a, b);
    const winner = cmp >= 0 ? a : b;
    const loser = cmp >= 0 ? b : a;
    if (new Date(winner.CreatedAtIso).getTime() === new Date(loser.CreatedAtIso).getTime()) {
        const merged = new UUIDSet([
            winner.ID,
            ...(winner.SameMsIDs ?? []),
            loser.ID,
            ...(loser.SameMsIDs ?? []),
        ]);
        return { CreatedAtIso: winner.CreatedAtIso, ID: winner.ID, SameMsIDs: Array.from(merged) };
    }
    return winner;
}

/**
 * Authoritative D61 approval-offering eligibility check (Astra R5-H6 / Opus R4-H2):
 * ALWAYS fails closed when proposal-ledger metadata is absent (no production-accessible bypass).
 */
export async function CheckDreamingCandidateD61Eligibility(params: {
    readonly Candidate: Pick<DreamSynthesizedCandidate, 'ProposalType' | 'SourceTrustCeiling' | 'ProposedPayload'>;
    readonly Sources: readonly CanonProposalSourceInput[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly Eligible: boolean; readonly Reason: string }> {
    if (!HasProposalLedgerEntity(params.Provider)) {
        return {
            Eligible: false,
            Reason: "Proposal ledger entity metadata ('MJ: AI Agent Learning Cycle Proposals') is unavailable; failing closed at $0 (Astra R5-H6).",
        };
    }
    if (params.Sources.length === 0 || params.Sources.every((s) => s.Kind === 'AgentRun')) {
        return {
            Eligible: false,
            Reason: 'AgentRun-only samples lack document or 2-human-author D61 corroboration (Astra R4-M3 / Opus R4-H2).',
        };
    }
    const { Facts } = await ResolveCanonProposalScoringInput(
        {
            ProposalType: params.Candidate.ProposalType,
            GraphID: null,
            SamplerStrategy: 'Distant Note Pair',
            SourceTrustCeiling: params.Candidate.SourceTrustCeiling ?? null,
            ProposedPayload: params.Candidate.ProposedPayload,
            PendingSources: params.Sources,
            ProposerUser: params.ContextUser,
            ProposerUserID: params.ContextUser.ID,
        },
        params.ContextUser,
        params.Provider,
    );
    const policy = EvaluateD61ProposalPolicy({
        SourceKind: Facts.SourceKind,
        HasDocumentSource: Facts.HasDocumentSource,
        DistinctUserCount: Facts.DerivedDistinctUserCount,
        SamplerStrategy: 'Distant Note Pair',
    });
    return {
        Eligible: policy.EligibleForApprovalOffering,
        Reason: policy.OfferingReason,
    };
}

/**
 * Batch-loads verified active non-system human creator `UserID`s for every note in a window in
 * O(1) queries (1 chunked `MJ: Record Changes` read + 1 chunked `MJ: Users` read) so D61 pair
 * screening evaluates thousands of candidate pairs in memory (Opus R5-M2).
 */
export async function BatchLoadWindowNoteHumanAuthors(
    noteIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<string>> {
    const authorByNoteId = new UUIDMap<string>();
    const uniqueIds = Array.from(new UUIDSet(noteIds.filter((id) => id.trim().length > 0)));
    if (uniqueIds.length === 0) {
        return authorByNoteId;
    }
    const notesEntityId = provider.EntityByName?.(AGENT_NOTES_ENTITY)?.ID ?? null;
    if (!notesEntityId || !provider.EntityByName?.(RECORD_CHANGES_ENTITY) || !provider.EntityByName?.(USERS_ENTITY)) {
        return authorByNoteId;
    }

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    const readUser = systemUser ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const escapedEntityId = EscapeSQLString(notesEntityId);
    const rawCreatorByNote = new UUIDMap<string>();
    const candidateUserIds = new UUIDSet();

    for (let offset = 0; offset < uniqueIds.length; offset += BATCH_ID_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + BATCH_ID_CHUNK_SIZE);
        const candidatesSql = chunk
            .flatMap((id) => {
                const norm = EscapeSQLString(NormalizeUUID(id).toLowerCase());
                return [`'${norm}'`, `'id|${norm}'`];
            })
            .join(', ');
        const rcRes = await rv.RunView<{ RecordID?: string | null; UserID?: string | null }>(
            {
                EntityName: RECORD_CHANGES_ENTITY,
                Fields: ['RecordID', 'UserID'],
                ExtraFilter: `[EntityID] = '${escapedEntityId}' AND [Type] = 'Create' AND LOWER([RecordID]) IN (${candidatesSql})`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!rcRes.Success) {
            throw new Error(
                `CanonDreamingD61Screener: failed reading '${RECORD_CHANGES_ENTITY}': ${rcRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        for (const row of rcRes.Results ?? []) {
            const rawRecId = row.RecordID?.trim();
            const uid = row.UserID?.trim();
            if (!rawRecId || !uid) {
                continue;
            }
            const bareId = rawRecId.toLowerCase().startsWith('id|') ? rawRecId.slice(3).trim() : rawRecId;
            if (!bareId) {
                continue;
            }
            if (systemUser?.ID && UUIDsEqual(uid, systemUser.ID)) {
                continue;
            }
            if (WellKnownUserSource.Instance.IsSystemUser(new UserInfo(provider, { ID: uid }))) {
                continue;
            }
            rawCreatorByNote.Set(bareId, uid);
            candidateUserIds.Add(uid);
        }
    }

    if (candidateUserIds.Size === 0) {
        return authorByNoteId;
    }

    const activeHumanUserIds = new UUIDSet();
    const userIdArray = Array.from(candidateUserIds);
    for (let offset = 0; offset < userIdArray.length; offset += BATCH_ID_CHUNK_SIZE) {
        const chunk = userIdArray.slice(offset, offset + BATCH_ID_CHUNK_SIZE);
        const inSql = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const userRes = await rv.RunView<{
            ID?: string;
            Name?: string;
            Email?: string;
            Type?: string;
            IsActive?: boolean;
        }>(
            {
                EntityName: USERS_ENTITY,
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                ExtraFilter: `[ID] IN (${inSql})`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!userRes.Success) {
            throw new Error(
                `CanonDreamingD61Screener: failed reading '${USERS_ENTITY}': ${userRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        for (const u of userRes.Results ?? []) {
            if (!u.ID || u.IsActive === false) {
                continue;
            }
            const probe = new UserInfo(provider, {
                ID: u.ID,
                Name: u.Name,
                Email: u.Email,
                Type: u.Type as UserInfo['Type'],
                IsActive: u.IsActive,
            });
            if (!WellKnownUserSource.Instance.IsSystemUser(probe)) {
                activeHumanUserIds.Add(u.ID);
            }
        }
    }

    for (const [noteId, uid] of rawCreatorByNote) {
        if (activeHumanUserIds.Has(uid)) {
            authorByNoteId.Set(noteId, uid);
        }
    }
    return authorByNoteId;
}

/**
 * Screens pending note pairs for D61 two-human-author eligibility in O(1) DB queries per window
 * (Opus R5-M2 / Astra R5-H6,H7), failing closed whenever proposal-ledger metadata is absent.
 */
export async function FilterD61EligibleNotePairs(params: {
    readonly PendingPairs: readonly DreamingSamplePair[];
    readonly AllWindowNotes: readonly NoteSampleRow[];
    readonly MaxSamples: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly Selected: DreamingSamplePair[]; readonly EligibleCount: number }> {
    if (params.PendingPairs.length === 0) {
        return { Selected: [], EligibleCount: 0 };
    }
    if (!HasProposalLedgerEntity(params.Provider)) {
        return { Selected: [], EligibleCount: 0 };
    }

    const windowNoteIds = Array.from(
        new UUIDSet([
            ...params.AllWindowNotes.map((n) => n.ID),
            ...params.PendingPairs.flatMap((p) =>
                p.Sources.filter(
                    (s): s is Extract<CanonProposalSourceInput, { Kind: 'Note' }> => s.Kind === 'Note',
                ).map((s) => s.NoteID),
            ),
        ]),
    );
    const authorByNoteId = await BatchLoadWindowNoteHumanAuthors(
        windowNoteIds,
        params.ContextUser,
        params.Provider,
    );

    // Quick window-level check: fewer than 2 distinct human authors across the entire window -> 0 eligible!
    const distinctWindowAuthors = new UUIDSet(Array.from(authorByNoteId.Values()));
    if (distinctWindowAuthors.Size < 2) {
        return { Selected: [], EligibleCount: 0 };
    }

    const inMemoryEligible: Array<{ readonly Pair: DreamingSamplePair; readonly VerifiedByBatchNoteAuthors: boolean }> = [];
    for (const pair of params.PendingPairs) {
        const pairAuthors = new UUIDSet();
        let hasNonNoteBacking = false;
        for (const src of pair.Sources) {
            if (src.Kind === 'Note') {
                const author = authorByNoteId.Get(src.NoteID);
                if (author) {
                    pairAuthors.Add(author);
                }
            } else if (src.Kind === 'Record' || src.Kind === 'GraphConcept' || src.Kind === 'GraphEdge') {
                hasNonNoteBacking = true;
            }
        }
        if (pairAuthors.Size >= 2) {
            inMemoryEligible.push({ Pair: pair, VerifiedByBatchNoteAuthors: true });
        } else if (hasNonNoteBacking) {
            inMemoryEligible.push({ Pair: pair, VerifiedByBatchNoteAuthors: false });
        }
    }

    if (inMemoryEligible.length === 0) {
        return { Selected: [], EligibleCount: 0 };
    }

    // Pairs already proven to have >= 2 distinct active non-system human creators via the batched
    // window query require ZERO additional DB queries (true O(1) queries per window — Opus R5-M2).
    // Non-note candidates still verify via the full authoritative D61 resolver up to MaxSamples.
    const selected: DreamingSamplePair[] = [];
    let checked = 0;
    for (const entry of inMemoryEligible) {
        checked++;
        if (entry.VerifiedByBatchNoteAuthors) {
            selected.push(entry.Pair);
            if (selected.length >= params.MaxSamples) {
                break;
            }
            continue;
        }
        const check = await CheckDreamingCandidateD61Eligibility({
            Candidate: { ProposalType: 'Create Note', ProposedPayload: {} },
            Sources: entry.Pair.Sources,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
        });
        if (check.Eligible) {
            selected.push(entry.Pair);
            if (selected.length >= params.MaxSamples) {
                break;
            }
        }
    }
    const uncheckedRemaining = Math.max(0, inMemoryEligible.length - checked);
    return {
        Selected: selected,
        EligibleCount: selected.length + uncheckedRemaining,
    };
}

/** Builds a partial checkpoint tag preserving already-completed sample signatures when a dreaming cycle fails mid-run (Opus R5-L4). */
export function BuildDreamingPartialFailureTag(params: {
    readonly ContentFingerprint: string | null;
    readonly ScopedUserTag: string;
    readonly PriorCompletedSignatures: readonly string[];
    readonly CompletedSampleHashes: readonly string[];
    readonly CurrentNoteWindowCursor: DreamingScanKeysetCursor | null;
    readonly CurrentRunWindowCursor: DreamingScanKeysetCursor | null;
    readonly CurrentMutationWindowCursor: DreamingScanKeysetCursor | null;
    readonly PriorCompletedNoteWatermark: DreamingScanKeysetCursor | null;
    readonly PriorCompletedRunWatermark: DreamingScanKeysetCursor | null;
    readonly PriorCompletedMutationWatermark: DreamingScanKeysetCursor | null;
    readonly MutationPassStartIso?: string | null;
    readonly NoteContentHashes?: ReadonlyMap<string, string>;
    readonly FailedSampleAttempts?: ReadonlyMap<string, number>;
    readonly StoppedAtCostCap: boolean;
    readonly FormatTag: (p: {
        readonly ScopedUserTag: string;
        readonly ContentFingerprint: string;
        readonly CompletedSignatures: readonly string[];
        readonly NoteScanCursor: DreamingScanKeysetCursor | null;
        readonly RunScanCursor: DreamingScanKeysetCursor | null;
        readonly MutationScanCursor?: DreamingScanKeysetCursor | null;
        readonly CompletedNoteWatermark?: DreamingScanKeysetCursor | null;
        readonly CompletedRunWatermark?: DreamingScanKeysetCursor | null;
        readonly CompletedMutationWatermark?: DreamingScanKeysetCursor | null;
        readonly MutationPassStartIso?: string | null;
        readonly NoteContentHashes?: ReadonlyMap<string, string>;
        readonly FailedSampleAttempts?: ReadonlyMap<string, number>;
        readonly AllWindowCompleted: boolean;
        readonly Capped: boolean;
        readonly Partial: boolean;
    }) => string;
}): string {
    const hasProgress =
        params.CompletedSampleHashes.length > 0 || (params.FailedSampleAttempts?.size ?? 0) > 0;
    if (!params.ContentFingerprint || !hasProgress) {
        return '';
    }
    return params.FormatTag({
        ScopedUserTag: params.ScopedUserTag,
        ContentFingerprint: params.ContentFingerprint,
        CompletedSignatures: Array.from(
            new Set([...params.PriorCompletedSignatures, ...params.CompletedSampleHashes]),
        ),
        NoteScanCursor: params.CurrentNoteWindowCursor,
        RunScanCursor: params.CurrentRunWindowCursor,
        MutationScanCursor: params.CurrentMutationWindowCursor,
        CompletedNoteWatermark: params.PriorCompletedNoteWatermark,
        CompletedRunWatermark: params.PriorCompletedRunWatermark,
        CompletedMutationWatermark: params.PriorCompletedMutationWatermark,
        MutationPassStartIso: params.MutationPassStartIso,
        NoteContentHashes: params.NoteContentHashes,
        FailedSampleAttempts: params.FailedSampleAttempts,
        AllWindowCompleted: false,
        Capped: params.StoppedAtCostCap,
        Partial: true,
    });
}

/**
 * Legacy non-V4 cycle check (Opus R7-M3): untagged base-format rows NEVER mark existing notes
 * complete on a first shared dreaming cycle, so this guard intentionally returns `false`.
 */
export function IsLegacyCycleNoNewActivity(_params: {
    readonly PriorNoteWatermark: DreamingScanKeysetCursor | null;
    readonly NoteScanCursor: DreamingScanKeysetCursor | null;
    readonly PriorContentFingerprint: string | null;
    readonly LastCycleEndedAtIso: string | null;
    readonly BoundedNotes: ReadonlyArray<NoteSampleRow & { __mj_UpdatedAt?: Date | string | null; __mj_CreatedAt?: Date | string | null }>;
    readonly BoundedRunsCount: number;
    readonly NotesLimitHit: boolean;
}): boolean {
    return false;
}

export function BuildEmptyNoNewActivitySampleResult(
    contentFingerprint: string,
    scopedUserTag: string,
) {
    return {
        Samples: [] as DreamingSamplePair[],
        RemainingUnprocessedCount: 0,
        ContentFingerprint: contentFingerprint,
        ScopedUserTag: scopedUserTag,
        PriorCompletedSignatures: [] as string[],
        LiveSampleSignatures: new Set<string>() as ReadonlySet<string>,
        CurrentNoteWindowCursor: null,
        CurrentRunWindowCursor: null,
        CurrentMutationWindowCursor: null,
        NextNoteScanCursor: null,
        NextRunScanCursor: null,
        NextMutationScanCursor: null,
        PriorCompletedNoteWatermark: null,
        PriorCompletedRunWatermark: null,
        PriorCompletedMutationWatermark: null,
        WindowEndNoteCursor: null,
        WindowEndRunCursor: null,
        WindowEndMutationCursor: null,
        IsMutationPass: false,
        WatermarkAdvanced: false,
        ResetWindowSignaturesOnPersist: false,
        NotesLimitHit: false,
        FailedRunsLimitHit: false,
        MutationsLimitHit: false,
        NoNewActivitySinceLastCycle: true,
        NoteContentHashes: new Map<string, string>() as ReadonlyMap<string, string>,
    };
}
