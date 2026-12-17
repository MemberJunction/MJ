import { BaseEntity, CompositeKey, EntityInfo, LogError } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MJRecordChangeEntity, MJRecordChangeSchema } from '@memberjunction/core-entities';

export const RECORD_CHANGE_SECURITY_FIELDS = ['ID', 'EntityID', 'RecordID', 'FullRecordJSON', 'ChangesJSON', 'ChangedAt'] as const;
export type RecordChangeSecurityField = (typeof RECORD_CHANGE_SECURITY_FIELDS)[number];

/**
 * Explicit allow-list of non-sensitive structural columns preserved on a Redacted concept's (or
 * redacted-endpoint edge's) `MJ: Record Changes` row (Findings 394 & 397). Every other column
 * (including `FullRecordJSON`, `ChangesJSON`, `ChangesDescription`, `ErrorLog`, `Comments`,
 * `RestoreReason`, `ChangeContext`, and any future text column) is nulled so hidden text cannot leak.
 */
export const REDACTED_RECORD_CHANGE_ALLOWED_FIELDS = new Set<string>([
    'id',
    'entityid',
    'recordid',
    'userid',
    'type',
    'source',
    'changedat',
    'status',
    '__mj_createdat',
    '__mj_updatedat',
]);

/**
 * Explicit allow-list of canonical `MJ: Record Changes` columns whose values are copied from the
 * hook-filtered `RunView` re-read when sanitizing a saved-query row whose re-read `EntityID`
 * belongs to a graph-scoped entity (Finding 469 / A39). Every other projected column (such as
 * `JSON_VALUE(FullRecordJSON, '$.Parent') AS P`, aliased payload extracts, `Comments`, or
 * `ErrorLog`) is forced to `null`.
 */
export const GRAPH_RECORD_CHANGE_QUERY_ALLOWED_FIELDS = new Set<string>([
    ...REDACTED_RECORD_CHANGE_ALLOWED_FIELDS,
    'entity',
    'user',
    'fullrecordjson',
    'changesjson',
    'changesdescription',
]);

/**
 * Canonical lowercase field names on `MJ: Record Changes` derived from the generated
 * `MJRecordChangeSchema` (used as fallback when unit-test `EntityInfo` mocks omit `Fields`).
 */
export const RECORD_CHANGE_ENTITY_FIELD_NAMES_LOWER: ReadonlySet<string> = new Set<string>([
    ...Object.keys(MJRecordChangeSchema.shape).map((k) => k.trim().toLowerCase()),
    '__mj_createdat',
    '__mj_updatedat',
]);

/**
 * Returns the lowercase set of field names belonging to `MJ: Record Changes` from live metadata
 * when available, falling back to {@link RECORD_CHANGE_ENTITY_FIELD_NAMES_LOWER}.
 */
export function BuildRecordChangeEntityFieldNamesSet(entity: EntityInfo | null | undefined): ReadonlySet<string> {
    if (entity?.Fields && entity.Fields.length > 0) {
        return new Set<string>(entity.Fields.map((f) => f.Name.trim().toLowerCase()));
    }
    return RECORD_CHANGE_ENTITY_FIELD_NAMES_LOWER;
}

/**
 * Projects a graph-scoped `MJ: Record Changes` saved-query row strictly from the authoritative
 * hook-filtered `rereadRow` (Finding 469 / A39): allow-listed columns receive the re-read values
 * (already redacted or parent-stripped by `GraphRecordChangesPostRunViewHook`), and every other
 * projected column on `originalRow` is set to `null`.
 */
export function SanitizeGraphRecordChangeQueryRow(
    originalRow: Record<string, unknown>,
    rereadRow: Record<string, unknown>,
): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(originalRow)) {
        const lower = key.trim().toLowerCase();
        if (GRAPH_RECORD_CHANGE_QUERY_ALLOWED_FIELDS.has(lower)) {
            const val = ReadJsonFieldCaseInsensitive(rereadRow, lower);
            sanitized[key] = val === undefined ? null : val;
        } else {
            sanitized[key] = null;
        }
    }
    return sanitized;
}

/**
 * Rebuilds a non-graph `MJ: Record Changes` saved-query row strictly from its authoritative
 * hook-filtered `rereadRow` (Finding 498 / A39). Never returns the raw projected row: columns
 * matching an `MJ: Record Changes` entity field take the re-read value, and every other
 * projected/aliased/computed column (which could carry a self-joined or spoofed graph payload)
 * is forced to `null`.
 */
export function SanitizeNonGraphRecordChangeQueryRow(
    originalRow: Record<string, unknown>,
    rereadRow: Record<string, unknown>,
    recordChangeFieldNamesLower: ReadonlySet<string>,
): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(originalRow)) {
        const lower = key.trim().toLowerCase();
        if (recordChangeFieldNamesLower.has(lower)) {
            const val = ReadJsonFieldCaseInsensitive(rereadRow, lower);
            sanitized[key] = val === undefined ? null : val;
        } else {
            sanitized[key] = null;
        }
    }
    return sanitized;
}

export function ReadRecordChangeRowField(row: unknown, fieldName: RecordChangeSecurityField): unknown {
    if (!row || typeof row !== 'object') {
        return undefined;
    }
    if (row instanceof MJRecordChangeEntity) {
        switch (fieldName) {
            case 'ID':
                return row.ID;
            case 'EntityID':
                return row.EntityID;
            case 'RecordID':
                return row.RecordID;
            case 'FullRecordJSON':
                return row.FullRecordJSON;
            case 'ChangesJSON':
                return row.ChangesJSON;
            case 'ChangedAt':
                return row.ChangedAt;
        }
    }
    if (row instanceof BaseEntity) {
        return row.GetFieldByName(fieldName)?.Value;
    }
    const rec = row as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rec, fieldName)) {
        return rec[fieldName];
    }
    return ReadJsonFieldCaseInsensitive(rec, fieldName.toLowerCase());
}

export function ReadJsonFieldCaseInsensitive(obj: Record<string, unknown>, targetLower: string): unknown {
    for (const [k, v] of Object.entries(obj)) {
        if (k.trim().toLowerCase() === targetLower) {
            return v;
        }
    }
    return undefined;
}

/**
 * Extracts all `GraphID` UUIDs referenced by a `MJ: Record Changes` row's `FullRecordJSON` and/or
 * `ChangesJSON` payloads (including both `OldValue` and `NewValue` on a graph reparent).
 */
export function ExtractGraphIdsFromRecordChangePayloads(
    fullRecordJson: string | null | undefined,
    changesJson: string | null | undefined,
): string[] {
    const seen = new UUIDSet();
    const ids: string[] = [];
    const add = (candidate: unknown): void => {
        if (typeof candidate !== 'string') {
            return;
        }
        const trimmed = candidate.trim();
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            ids.push(trimmed);
        }
    };

    if (typeof fullRecordJson === 'string' && fullRecordJson.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(fullRecordJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                add(ReadJsonFieldCaseInsensitive(parsed as Record<string, unknown>, 'graphid'));
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing FullRecordJSON for GraphID extraction: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    if (typeof changesJson === 'string' && changesJson.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(changesJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const entry = ReadJsonFieldCaseInsensitive(parsed as Record<string, unknown>, 'graphid');
                if (typeof entry === 'string') {
                    add(entry);
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const changeObj = entry as Record<string, unknown>;
                    add(ReadJsonFieldCaseInsensitive(changeObj, 'oldvalue'));
                    add(ReadJsonFieldCaseInsensitive(changeObj, 'newvalue'));
                }
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing ChangesJSON for GraphID extraction: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    return ids;
}

/**
 * Extracts the bare primary-key UUID from a `MJ: Record Changes.RecordID` value (handling both
 * `'ID|<uuid>'` concatenated keys and bare `'<uuid>'` strings).
 */
export function ExtractSingleRecordIdFromChange(entity: EntityInfo, rawRecordId: string | null | undefined): string | null {
    const trimmed = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
    if (trimmed.length === 0) {
        return null;
    }
    try {
        const key = CompositeKey.FromRecordID(entity, trimmed);
        const firstVal = key.KeyValuePairs[0]?.Value;
        const normalized = firstVal != null ? String(firstVal).trim() : '';
        return normalized.length > 0 ? normalized : null;
    } catch {
        const pipeIdx = trimmed.indexOf('|');
        const fallback = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1).trim() : trimmed;
        return fallback.length > 0 ? fallback : null;
    }
}

export function RedactRecordChangeRowByAllowList(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        for (const field of row.Fields) {
            if (!REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(field.Name.trim().toLowerCase()) && field.Value != null) {
                if (typeof field.ResetNeverSetFlag === 'function') {
                    field.ResetNeverSetFlag();
                }
                field.Value = null;
                field.ResetOldValue();
            }
        }
        return row;
    }
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        if (!REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(key.trim().toLowerCase())) {
            copy[key] = null;
        }
    }
    return copy;
}

/**
 * Extracts `ParentID` values referenced inside `FullRecordJSON` (`ParentID`) and `ChangesJSON`
 * (`ParentID.OldValue` / `ParentID.NewValue`) for an `MJ: Graph Concepts` change row (Finding 394).
 */
export function ExtractParentIdsFromConceptChangePayloads(
    fullRecordJson: string | null | undefined,
    changesJson: string | null | undefined,
): { ParentIds: string[]; ParseError: boolean } {
    const ids: string[] = [];
    const seen = new Set<string>();
    let parseError = false;
    const add = (val: unknown): void => {
        if (typeof val === 'string' && val.trim().length > 0) {
            const trimmed = val.trim();
            const lower = trimmed.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                ids.push(trimmed);
            }
        }
    };
    if (typeof fullRecordJson === 'string' && fullRecordJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(fullRecordJson) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                add(parsed['ParentID'] ?? parsed['parentId'] ?? parsed['parentid']);
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing FullRecordJSON for ParentID extraction: ${err instanceof Error ? err.message : String(err)}`);
            parseError = true;
        }
    }
    if (typeof changesJson === 'string' && changesJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(changesJson) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const entry = parsed['ParentID'] ?? parsed['parentId'] ?? parsed['parentid'];
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const delta = entry as Record<string, unknown>;
                    add(delta['OldValue'] ?? delta['oldValue']);
                    add(delta['NewValue'] ?? delta['newValue']);
                }
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing ChangesJSON for ParentID extraction: ${err instanceof Error ? err.message : String(err)}`);
            parseError = true;
        }
    }
    return { ParentIds: ids, ParseError: parseError };
}

/**
 * Extracts concept endpoint IDs referenced inside an `MJ: Graph Edges` change row's
 * `FullRecordJSON` and `ChangesJSON` whenever `SourceEntityID` or `TargetEntityID` names
 * `MJ: Graph Concepts` (Finding 397). Also reports `HasBothEndpointEntities` (Finding 411):
 * true ONLY when both `SourceEntityID` and `TargetEntityID` were explicitly present as non-empty
 * strings in the payload, so empty/partial edge change rows trigger a live-edge lookup (or fail
 * closed if the edge no longer exists).
 */
export function ExtractConceptEndpointsFromEdgeChangePayloads(
    fullRecordJson: string | null | undefined,
    changesJson: string | null | undefined,
    conceptsEntityId: string,
): { ConceptIds: string[]; ParseError: boolean; HasBothEndpointEntities: boolean } {
    const ids: string[] = [];
    const seen = new Set<string>();
    let parseError = false;
    let sawSourceEntity = false;
    let sawTargetEntity = false;
    const add = (val: unknown): void => {
        if (typeof val === 'string' && val.trim().length > 0) {
            const trimmed = val.trim();
            const lower = trimmed.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                ids.push(trimmed);
            }
        }
    };
    const isNonEmptyString = (val: unknown): val is string => typeof val === 'string' && val.trim().length > 0;
    const isConceptEntity = (val: unknown): boolean => typeof val === 'string' && UUIDsEqual(val, conceptsEntityId);
    const checkPair = (entityVal: unknown, recordVal: unknown, side: 'source' | 'target'): void => {
        if (isNonEmptyString(entityVal)) {
            if (side === 'source') sawSourceEntity = true;
            else sawTargetEntity = true;
        }
        if (isConceptEntity(entityVal)) {
            add(recordVal);
        }
    };
    if (typeof fullRecordJson === 'string' && fullRecordJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(fullRecordJson) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const obj = parsed as Record<string, unknown>;
                checkPair(ReadJsonFieldCaseInsensitive(obj, 'sourceentityid'), ReadJsonFieldCaseInsensitive(obj, 'sourcerecordid'), 'source');
                checkPair(ReadJsonFieldCaseInsensitive(obj, 'targetentityid'), ReadJsonFieldCaseInsensitive(obj, 'targetrecordid'), 'target');
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing edge FullRecordJSON for endpoint extraction: ${err instanceof Error ? err.message : String(err)}`);
            parseError = true;
        }
    }
    if (typeof changesJson === 'string' && changesJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(changesJson) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const obj = parsed as Record<string, unknown>;
                const extractSide = (entityField: string, recordField: string, side: 'source' | 'target'): void => {
                    const eEntry = ReadJsonFieldCaseInsensitive(obj, entityField);
                    const rEntry = ReadJsonFieldCaseInsensitive(obj, recordField);
                    const eVals =
                        eEntry && typeof eEntry === 'object' && !Array.isArray(eEntry)
                            ? [ReadJsonFieldCaseInsensitive(eEntry as Record<string, unknown>, 'oldvalue'), ReadJsonFieldCaseInsensitive(eEntry as Record<string, unknown>, 'newvalue')]
                            : [eEntry];
                    const rVals =
                        rEntry && typeof rEntry === 'object' && !Array.isArray(rEntry)
                            ? [ReadJsonFieldCaseInsensitive(rEntry as Record<string, unknown>, 'oldvalue'), ReadJsonFieldCaseInsensitive(rEntry as Record<string, unknown>, 'newvalue')]
                            : [rEntry];
                    if (eVals.some((ev) => isNonEmptyString(ev))) {
                        if (side === 'source') sawSourceEntity = true;
                        else sawTargetEntity = true;
                    }
                    if (eVals.some((ev) => isConceptEntity(ev))) {
                        for (const rv of rVals) {
                            add(rv);
                        }
                    }
                };
                extractSide('sourceentityid', 'sourcerecordid', 'source');
                extractSide('targetentityid', 'targetrecordid', 'target');
            }
        } catch (err: unknown) {
            LogError(`GraphRecordChangesReadSecurityHook: failed parsing edge ChangesJSON for endpoint extraction: ${err instanceof Error ? err.message : String(err)}`);
            parseError = true;
        }
    }
    return { ConceptIds: ids, ParseError: parseError, HasBothEndpointEntities: sawSourceEntity && sawTargetEntity };
}

function stripParentKeyFromJsonString(raw: unknown): { Value: string | null; HadParentKey: boolean; Failed: boolean } {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return { Value: typeof raw === 'string' ? raw : null, HadParentKey: false, Failed: false };
    }
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Value: null, HadParentKey: false, Failed: true };
        }
        const obj = { ...(parsed as Record<string, unknown>) };
        let hadParentKey = false;
        for (const key of Object.keys(obj)) {
            const lower = key.trim().toLowerCase();
            // Findings 394 & 411: strip BOTH virtual Parent name AND ParentID when the parent concept is not Allowed.
            if (lower === 'parent' || lower === 'parentid') {
                delete obj[key];
                hadParentKey = true;
            }
        }
        return { Value: hadParentKey ? JSON.stringify(obj) : raw, HadParentKey: hadParentKey, Failed: false };
    } catch (err: unknown) {
        LogError(`GraphRecordChangesReadSecurityHook: failed parsing JSON payload while stripping Parent/ParentID keys: ${err instanceof Error ? err.message : String(err)}`);
        return { Value: null, HadParentKey: false, Failed: true };
    }
}

/**
 * Strips the virtual `Parent` key from `FullRecordJSON` and `ChangesJSON` on an Allowed concept
 * change row whose parent concept did not resolve `'Allowed'` (Finding 394). If either JSON blob
 * cannot be safely parsed, nulls both columns (fail closed). Never mutates frozen cache rows.
 */
export function StripParentNameFromRecordChangePayload(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const fullRes = stripParentKeyFromJsonString(ReadRecordChangeRowField(row, 'FullRecordJSON'));
    const changesRes = stripParentKeyFromJsonString(ReadRecordChangeRowField(row, 'ChangesJSON'));
    const nullBoth = fullRes.Failed || changesRes.Failed;
    const nextFull = nullBoth ? null : fullRes.Value;
    const nextChanges = nullBoth ? null : changesRes.Value;
    const clearDesc = nullBoth || changesRes.HadParentKey;

    if (row instanceof BaseEntity) {
        const fullField = row.GetFieldByName('FullRecordJSON');
        if (fullField && fullField.Value !== nextFull) {
            fullField.Value = nextFull;
            fullField.ResetOldValue();
        }
        const changesField = row.GetFieldByName('ChangesJSON');
        if (changesField && changesField.Value !== nextChanges) {
            changesField.Value = nextChanges;
            changesField.ResetOldValue();
        }
        if (clearDesc) {
            const descField = row.GetFieldByName('ChangesDescription');
            if (descField && descField.Value != null) {
                descField.Value = null;
                descField.ResetOldValue();
            }
        }
        return row;
    }

    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'fullrecordjson') {
            copy[key] = nextFull;
        } else if (lower === 'changesjson') {
            copy[key] = nextChanges;
        } else if (clearDesc && lower === 'changesdescription') {
            copy[key] = null;
        }
    }
    return copy;
}
