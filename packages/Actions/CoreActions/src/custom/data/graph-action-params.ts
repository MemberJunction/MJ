import type { RunActionParams } from '@memberjunction/actions-base';
import { ParseAsOfDate, type ConceptMatch, type GraphEndpointInput } from '@memberjunction/core-entities';
import { IsPlainObject } from '@memberjunction/global';

/**
 * Parameter helpers shared by the semantic-graph actions (`Get Graph Context`, `Find Graph Path`,
 * `Propose Canon Domains`). Agents pass values in many shapes (native arrays, JSON strings,
 * comma-separated lists, either key casing), so the parsing lives here once.
 */

/** The raw value of the parameter `name` (case-insensitive), or `undefined`. */
export function GetGraphActionParam(params: RunActionParams, name: string): unknown {
    const lower = name.trim().toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower)?.Value;
}

/** The parameter as a trimmed string, or `undefined` when absent or blank. */
export function GetGraphActionString(params: RunActionParams, name: string): string | undefined {
    const value = GetGraphActionParam(params, name);
    const text = value != null ? String(value).trim() : '';
    return text.length > 0 ? text : undefined;
}

/**
 * The graph scope requested by the `GraphName` and/or `GraphNames` parameters (D52 / Finding 53):
 * - `{ Explicit: false, Names: [] }` when both are absent (`null`/`undefined`): there is no default graph;
 *   the caller searches every active Canon graph it can see, and a name found in more than one is ambiguous.
 * - `{ Explicit: true, Names }` otherwise, deduplicated case-insensitively. An explicitly blank `GraphName`
 *   (`""`, `"   "`) or empty `GraphNames` (`[]`, `""`) yields `Names: []` so callers fail closed instead of
 *   silently widening the search.
 */
export function ResolveRequestedGraphScope(params: RunActionParams): { Explicit: boolean; Names: string[] } {
    const rawSingle = GetGraphActionParam(params, 'GraphName');
    const single = rawSingle != null ? String(rawSingle).trim() : undefined;
    const rawMulti = GetGraphActionParam(params, 'GraphNames');
    const multi = ParseGraphActionStringList(rawMulti);
    if (single === undefined && rawMulti == null) {
        return { Explicit: false, Names: [] };
    }
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (value: string): void => {
        const trimmed = value.trim();
        const key = trimmed.toLowerCase();
        if (trimmed && !seen.has(key)) {
            seen.add(key);
            names.push(trimmed);
        }
    };
    if (single) {
        add(single);
    }
    if (multi) {
        for (const entry of multi) {
            add(entry);
        }
    }
    return { Explicit: true, Names: names };
}

/** The parameter as a finite number, else `defaultValue`. */
export function GetGraphActionNumber(params: RunActionParams, name: string, defaultValue: number): number {
    const value = GetGraphActionParam(params, name);
    const num = value != null && value !== '' ? Number(value) : NaN;
    return Number.isFinite(num) ? num : defaultValue;
}

/** The parameter as a boolean (`true`/`1`/`yes`, `false`/`0`/`no`), else `defaultValue`. */
export function GetGraphActionBoolean(params: RunActionParams, name: string, defaultValue: boolean): boolean {
    const value = GetGraphActionParam(params, name);
    if (typeof value === 'boolean') {
        return value;
    }
    const text = value != null ? String(value).trim().toLowerCase() : '';
    if (text === 'true' || text === '1' || text === 'yes') {
        return true;
    }
    if (text === 'false' || text === '0' || text === 'no') {
        return false;
    }
    return defaultValue;
}

/** An optional weight in `[0, 1]`, or `undefined` when absent or not a number. */
export function GetGraphActionWeight(params: RunActionParams, name: string): number | undefined {
    const value = GetGraphActionParam(params, name);
    const num = value != null && value !== '' ? Number(value) : NaN;
    return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : undefined;
}

/** Result of parsing an optional point-in-time date action parameter (such as `AsOfDate`). */
export interface ParsedGraphActionDate {
    Provided: boolean;
    Valid: boolean;
    /** Parsed `Date` instant (UTC midnight for date-only strings). */
    Value?: Date;
    /**
     * Value to forward into engine/resolver `AsOfDate` options (Finding 247): preserves date-only
     * ISO strings (`'YYYY-MM-DD'`) verbatim so action and engine agree on whole-UTC-day overlap
     * semantics, and carries a `Date` for full timestamps or `Date` inputs.
     */
    AsOfValue?: Date | string;
    /** `true` when the raw input was a date-only ISO string (`'YYYY-MM-DD'`). */
    IsDateOnly?: boolean;
}

/**
 * Parse an optional date parameter (`Date` or strict ISO date/timestamp string).
 * - Absent, `null`, or blank string → `{ Provided: false, Valid: true }`.
 * - Valid date-only string (`'YYYY-MM-DD'`) → `{ Provided: true, Valid: true, Value: Date, AsOfValue: 'YYYY-MM-DD', IsDateOnly: true }`.
 * - Valid ISO datetime (with explicit offset) or `Date` → `{ Provided: true, Valid: true, Value: Date, AsOfValue: Date, IsDateOnly: false }`.
 * - Invalid value → `{ Provided: true, Valid: false }` so callers fail closed rather than silently defaulting to today.
 */
export function GetGraphActionDate(params: RunActionParams, name: string): ParsedGraphActionDate {
    const raw = GetGraphActionParam(params, name);
    if (raw === undefined || raw === null) {
        return { Provided: false, Valid: true };
    }
    if (typeof raw === 'string' && raw.trim().length === 0) {
        return { Provided: false, Valid: true };
    }
    if (raw instanceof Date || typeof raw === 'string') {
        const parsed = ParseAsOfDate(raw);
        if (!parsed.Valid) {
            return { Provided: true, Valid: false };
        }
        return {
            Provided: true,
            Valid: true,
            Value: parsed.Date,
            AsOfValue: parsed.IsDateOnly && typeof raw === 'string' ? raw.trim() : parsed.Date,
            IsDateOnly: parsed.IsDateOnly,
        };
    }
    return { Provided: true, Valid: false };
}

/**
 * A list of strings from a native array, a JSON array string, or a comma-separated string.
 * `undefined` when the value is absent or yields nothing.
 */
export function ParseGraphActionStringList(raw: unknown): string[] | undefined {
    let items: unknown[] = [];
    if (Array.isArray(raw)) {
        items = raw;
    } else if (typeof raw === 'string' && raw.trim()) {
        const trimmed = raw.trim();
        items = trimmed.startsWith('[') ? parseJsonArray(trimmed) ?? trimmed.split(',') : trimmed.split(',');
    }
    const list = items.map((x) => String(x).trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
}

/**
 * A list of seed-like items (strings or objects) from a native array, a JSON string (array or
 * single object), a single object, or a comma-separated string.
 */
export function ParseGraphActionItemList(raw: unknown): unknown[] {
    if (raw == null) {
        return [];
    }
    if (Array.isArray(raw)) {
        return raw;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) {
            return [];
        }
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
            try {
                const parsed: unknown = JSON.parse(trimmed);
                return Array.isArray(parsed) ? parsed : [parsed];
            } catch {
                return [trimmed]; // not JSON after all: treat the whole text as one concept name
            }
        }
        return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return typeof raw === 'object' ? [raw] : [];
}

/**
 * A record reference `{ EntityName, RecordID }` (either key casing) from a plain object, or
 * `undefined` when the object does not carry both.
 */
export function ParseGraphRecordRef(item: unknown): { EntityName: string; RecordID: string; EntityID?: string } | undefined {
    if (!IsPlainObject(item)) {
        return undefined;
    }
    const entityName = readText(item, 'EntityName', 'entityName');
    const recordId = readText(item, 'RecordID', 'recordId');
    if (!entityName || !recordId) {
        return undefined;
    }
    const entityId = typeof item['EntityID'] === 'string' ? item['EntityID'] : undefined;
    return { EntityName: entityName, RecordID: recordId, EntityID: entityId };
}

/**
 * One end of a path from an action parameter: a record object, a JSON string of one, a concept
 * object (`{ Concept }`), or plain text naming a concept (its name, a synonym, or its ID).
 */
export function ParseGraphEndpoint(raw: unknown): GraphEndpointInput | undefined {
    if (typeof raw === 'string' && !raw.trim().startsWith('{')) {
        return raw.trim() ? { Concept: raw.trim() } : undefined; // plain text names one concept, commas and all
    }
    const item = ParseGraphActionItemList(raw)[0];
    if (typeof item === 'string') {
        return item.trim() ? { Concept: item.trim() } : undefined;
    }
    const record = ParseGraphRecordRef(item);
    if (record) {
        return { EntityName: record.EntityName, RecordID: record.RecordID };
    }
    if (IsPlainObject(item)) {
        const concept = readText(item, 'Concept', 'concept');
        return concept ? { Concept: concept } : undefined;
    }
    return undefined;
}

/** Ambiguous concept candidates as plain rows an agent can read and pick from (includes owning graph per D52). */
export function DescribeConceptCandidates(candidates: readonly ConceptMatch[]): Array<{
    Name: string;
    RecordID: string;
    GraphName?: string;
    GraphID?: string;
    Status?: ConceptMatch['Status'];
    Description: string | null;
    Score: number;
}> {
    return candidates.map((c) => ({
        Name: c.Node.Label,
        RecordID: c.Node.RecordID,
        ...(c.GraphName ? { GraphName: c.GraphName } : {}),
        ...(c.GraphID ? { GraphID: c.GraphID } : {}),
        ...(c.Status ? { Status: c.Status } : {}),
        Description: c.Node.Description,
        Score: c.Score,
    }));
}

/** Set (or replace) the output parameter `name`. */
export function SetGraphActionOutput(params: RunActionParams, name: string, value: unknown): void {
    if (!params.Params) {
        return;
    }
    const lower = name.trim().toLowerCase();
    const existing = params.Params.find((p) => p.Name.trim().toLowerCase() === lower && p.Type === 'Output');
    if (existing) {
        existing.Value = value;
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function parseJsonArray(text: string): unknown[] | undefined {
    try {
        const parsed: unknown = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : undefined;
    } catch {
        return undefined; // caller falls back to a comma split
    }
}

function readText(item: Record<string, unknown>, ...keys: string[]): string {
    for (const key of keys) {
        const value = item[key];
        if (value != null && String(value).trim()) {
            return String(value).trim();
        }
    }
    return '';
}
