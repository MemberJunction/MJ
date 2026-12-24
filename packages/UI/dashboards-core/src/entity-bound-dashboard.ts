/**
 * @fileoverview Pure-TS contract and helpers for Entity-Bound Record Dashboards (`BoundEntityName`).
 *
 * An entity-bound dashboard declares `BoundEntityName` at the top level of its `UIConfigDetails`
 * JSON (`DashboardConfig`), binding the dashboard to a specific MJ entity's primary key
 * (`CompositeKey`, supporting both single-column and multi-column composite PKs).
 *
 * Pure TypeScript — zero Angular, zero DOM.
 */

import {
    CompositeKey,
    KeyValuePair,
    type EntityFieldInfo,
    type EntityInfo,
    type PropertyValue,
} from '@memberjunction/core';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';
import type { DashboardProperty } from './dashboard-properties.js';
import type { DashboardConfig } from './dashboard-types.js';

/** Minimal dashboard shape accepted by {@link GetDashboardBoundEntityName} and {@link IsEntityBoundDashboard}. */
export type DashboardBoundEntitySource =
    | Partial<Pick<DashboardConfig, 'BoundEntityName'>>
    | { UIConfigDetails?: string | null; BoundEntityName?: string | null }
    | string
    | null
    | undefined;

/** Minimal dashboard candidate passed to {@link MatchDashboardsForEntity}. */
export interface DashboardMatchCandidate {
    ID: string;
    Name: string;
    Description?: string | null;
    Type?: string | null;
    UIConfigDetails?: string | null;
    BoundEntityName?: string | null;
}

/** How a matched dashboard binds to the host entity row. */
export type DashboardEntityMatchKind = 'direct' | 'foreign-key';

/** One dashboard matched to an entity via {@link MatchDashboardsForEntity}. */
export interface MatchedEntityDashboard {
    DashboardID: string;
    DashboardName: string;
    Description: string | null;
    BoundEntityName: string;
    MatchKind: DashboardEntityMatchKind;
    LayoutMode: 'card-grid' | 'golden-layout';
    /** Populated for `'foreign-key'` matches: the outbound FK field name on the host entity. */
    SourceForeignKeyField?: string;
    /** Human-readable display label for the outbound FK field. */
    SourceForeignKeyDisplayName?: string;
}

/** Ranked dashboard matches for an entity: direct PK matches first, then related FK matches. */
export interface EntityDashboardMatchResult {
    DirectMatches: MatchedEntityDashboard[];
    ForeignKeyMatches: MatchedEntityDashboard[];
}

/** Options controlling {@link MatchDashboardsForEntity}. */
export interface MatchDashboardsForEntityOptions {
    /**
     * Lowercase or exact field names denied to the current user by Field-Level Security.
     * Outbound FK fields in this set are excluded from `ForeignKeyMatches`.
     */
    DeniedFieldNames?: ReadonlySet<string> | readonly string[];
}

const NUMERIC_SQL_TYPES = new Set([
    'int', 'integer', 'bigint', 'smallint', 'tinyint',
    'decimal', 'numeric', 'float', 'real', 'double',
    'double precision', 'money', 'smallmoney', 'number',
]);

const UUID_SQL_TYPES = new Set(['uniqueidentifier', 'uuid']);

/** Memoization cache keyed by dashboard object reference so repeated filter passes avoid re-parsing JSON. */
const boundEntityMemo = new WeakMap<object, { Raw: string | null | undefined; Bound: string | null }>();

/**
 * Validates that a candidate PK/FK scalar value conforms to the target `EntityFieldInfo` SQL type.
 * Prevents arbitrary or malformed URL/row strings from being treated as typed UUID or numeric keys.
 */
export function IsValidPrimaryKeyValueForField(field: Pick<EntityFieldInfo, 'Type'>, value: unknown): boolean {
    if (value === null || value === undefined) {
        return false;
    }
    const sqlType = (field.Type ?? '').trim().toLowerCase();
    if (UUID_SQL_TYPES.has(sqlType)) {
        return typeof value === 'string' && IsValidUUID(value.trim());
    }
    if (NUMERIC_SQL_TYPES.has(sqlType)) {
        if (typeof value === 'number') {
            return Number.isFinite(value);
        }
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed) return false;
            const parsed = Number(trimmed);
            return Number.isFinite(parsed);
        }
        return false;
    }
    if (typeof value === 'string') {
        return value.trim().length > 0;
    }
    return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'boolean';
}

/**
 * Extracts and trims `BoundEntityName` from a parsed `DashboardConfig`, a raw `UIConfigDetails`
 * JSON string, or an `MJDashboardEntity`-like object. Memoizes object lookups keyed by the raw
 * `UIConfigDetails` string to avoid repeated JSON parsing across gallery filters.
 */
export function GetDashboardBoundEntityName(source: DashboardBoundEntitySource): string | null {
    if (!source) {
        return null;
    }
    if (typeof source === 'string') {
        return parseBoundEntityFromJson(source);
    }

    // Fast path: direct property on config/object
    if (typeof source.BoundEntityName === 'string') {
        const trimmed = source.BoundEntityName.trim();
        return trimmed.length > 0 ? trimmed : null;
    }

    const raw = 'UIConfigDetails' in source ? source.UIConfigDetails : undefined;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }

    const cached = boundEntityMemo.get(source);
    if (cached && cached.Raw === raw) {
        return cached.Bound;
    }
    const resolved = parseBoundEntityFromJson(raw);
    boundEntityMemo.set(source, { Raw: raw, Bound: resolved });
    return resolved;
}

/** Returns `true` when the dashboard declares a non-empty `BoundEntityName`. */
export function IsEntityBoundDashboard(source: DashboardBoundEntitySource): boolean {
    return GetDashboardBoundEntityName(source) !== null;
}

function parseBoundEntityFromJson(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) {
        return null;
    }
    // Quick substring pre-check before JSON.parse so standalone dashboards avoid parsing overhead
    if (!trimmed.includes('BoundEntityName')) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        const obj = parsed as Record<string, unknown>;
        const candidate = typeof obj['BoundEntityName'] === 'string' ? obj['BoundEntityName'] : null;
        if (!candidate) {
            return null;
        }
        const normalized = candidate.trim();
        return normalized.length > 0 ? normalized : null;
    } catch {
        return null;
    }
}

/**
 * Normalizes a parent record, `CompositeKey`, or compact URL key string into a `CompositeKey`
 * plus bound dashboard property values (PK fields, `RecordID`, `RecordKey`, `<EntityShortName>ID`
 * aliases, declared `DashboardProperty` matches, and `@record.<Field>` entries).
 */
export function BuildBoundRecordPropertyValues(
    entityInfo: EntityInfo | null | undefined,
    recordOrKey: CompositeKey | Record<string, unknown> | string | null | undefined,
    existingProperties?: readonly DashboardProperty[] | null,
): Record<string, PropertyValue> {
    if (!recordOrKey) {
        return {};
    }

    const out: Record<string, PropertyValue> = {};
    const recordObj = isPlainRecord(recordOrKey) ? recordOrKey : null;
    const compositeKey = resolveCompositeKeyFromInput(entityInfo, recordOrKey);

    if (compositeKey && compositeKey.KeyValuePairs.length > 0) {
        for (const pair of compositeKey.KeyValuePairs) {
            const pv = toPropertyValue(pair.Value);
            if (pv !== undefined) {
                out[pair.FieldName] = pv;
                out[`@record.${pair.FieldName}`] = pv;
            }
        }

        const compactSegment = compositeKey.ToCompactURLSegment();
        if (compactSegment) {
            out['RecordKey'] = compactSegment;
        }

        if (compositeKey.KeyValuePairs.length === 1) {
            const singleVal = toPropertyValue(compositeKey.KeyValuePairs[0].Value);
            if (singleVal !== undefined) {
                out['RecordID'] = singleVal;
                if (entityInfo) {
                    for (const alias of buildEntityIdAliases(entityInfo)) {
                        if (!(alias in out)) {
                            out[alias] = singleVal;
                        }
                    }
                }
            }
        } else if (compactSegment) {
            out['RecordID'] = compactSegment;
        }
    }

    if (recordObj) {
        for (const [fieldName, rawValue] of Object.entries(recordObj)) {
            const pv = toPropertyValue(rawValue);
            if (pv !== undefined) {
                out[`@record.${fieldName}`] = pv;
            }
        }
    }

    // Align casing & aliases with explicitly declared DashboardProperties
    if (existingProperties && existingProperties.length > 0) {
        const lowerIndex = new Map<string, PropertyValue>();
        for (const [k, v] of Object.entries(out)) {
            lowerIndex.set(k.toLowerCase(), v);
        }
        for (const prop of existingProperties) {
            const propName = prop.Name?.trim();
            if (!propName || propName in out) continue;
            const exactLower = lowerIndex.get(propName.toLowerCase());
            if (exactLower !== undefined) {
                out[propName] = exactLower;
                continue;
            }
            if (recordObj) {
                const recordMatch = findRecordFieldCaseInsensitive(recordObj, propName);
                const pv = toPropertyValue(recordMatch);
                if (pv !== undefined) {
                    out[propName] = pv;
                }
            }
        }
    }

    return out;
}

/**
 * Ranks entity-bound dashboards for a host entity in two clean groups:
 * 1. `DirectMatches` — dashboards whose `BoundEntityName` equals `entityInfo.Name` (auto-binds PK).
 * 2. `ForeignKeyMatches` — dashboards whose `BoundEntityName` matches an outbound FK's `RelatedEntity`
 *    (excluding any FK field denied by Field-Level Security via `options.DeniedFieldNames`).
 */
export function MatchDashboardsForEntity(
    dashboards: readonly DashboardMatchCandidate[],
    entityInfo: EntityInfo | null | undefined,
    options?: MatchDashboardsForEntityOptions,
): EntityDashboardMatchResult {
    const directMatches: MatchedEntityDashboard[] = [];
    const seenDirectIds = new UUIDSet();
    const foreignKeyMatches: MatchedEntityDashboard[] = [];
    if (!entityInfo || !Array.isArray(dashboards) || dashboards.length === 0) {
        return { DirectMatches: directMatches, ForeignKeyMatches: foreignKeyMatches };
    }

    const hostEntityLower = entityInfo.Name.trim().toLowerCase();
    const deniedLower = new Set<string>();
    if (options?.DeniedFieldNames) {
        for (const name of options.DeniedFieldNames) {
            deniedLower.add(name.trim().toLowerCase());
        }
    }

    // Collect readable outbound FK fields on the host entity
    const fkFieldsByRelatedLower = new Map<string, EntityFieldInfo[]>();
    for (const field of entityInfo.Fields ?? []) {
        const rel = field.RelatedEntity?.trim();
        if (!rel) continue;
        if (deniedLower.has(field.Name.trim().toLowerCase())) continue;
        const key = rel.toLowerCase();
        const list = fkFieldsByRelatedLower.get(key) ?? [];
        list.push(field);
        fkFieldsByRelatedLower.set(key, list);
    }

    for (const candidate of dashboards) {
        if (candidate.Type && candidate.Type !== 'Config') {
            continue;
        }
        const boundName = GetDashboardBoundEntityName(candidate);
        if (!boundName) {
            continue;
        }
        const boundLower = boundName.toLowerCase();
        const layoutMode: 'card-grid' | 'golden-layout' = typeof candidate.UIConfigDetails === 'string' && candidate.UIConfigDetails.includes('"card-grid"')
            ? 'card-grid'
            : 'golden-layout';
        if (boundLower === hostEntityLower) {
            if (!seenDirectIds.Has(candidate.ID)) {
                seenDirectIds.Add(candidate.ID);
                directMatches.push({
                    DashboardID: candidate.ID,
                    DashboardName: candidate.Name,
                    Description: candidate.Description ?? null,
                    BoundEntityName: boundName,
                    MatchKind: 'direct',
                    LayoutMode: layoutMode,
                });
            }
            continue;
        }

        const fkFields = fkFieldsByRelatedLower.get(boundLower);
        if (fkFields && fkFields.length > 0) {
            for (const fkField of fkFields) {
                foreignKeyMatches.push({
                    DashboardID: candidate.ID,
                    DashboardName: candidate.Name,
                    Description: candidate.Description ?? null,
                    BoundEntityName: boundName,
                    MatchKind: 'foreign-key',
                    LayoutMode: layoutMode,
                    SourceForeignKeyField: fkField.Name,
                    SourceForeignKeyDisplayName: fkField.DisplayNameOrName || fkField.Name,
                });
            }
        }
    }

    directMatches.sort((a, b) => a.DashboardName.localeCompare(b.DashboardName));
    foreignKeyMatches.sort((a, b) => {
        const nameCmp = a.DashboardName.localeCompare(b.DashboardName);
        if (nameCmp !== 0) return nameCmp;
        return (a.SourceForeignKeyField ?? '').localeCompare(b.SourceForeignKeyField ?? '');
    });

    return { DirectMatches: directMatches, ForeignKeyMatches: foreignKeyMatches };
}

/**
 * Resolves a record, `CompositeKey`, or compact URL segment string into a validated `CompositeKey`
 * for `entityInfo`. Rejects malformed values whose types fail PK field validation (M6).
 */
export function ResolveBoundCompositeKey(
    entityInfo: EntityInfo | null | undefined,
    recordOrKey: CompositeKey | Record<string, unknown> | string | null | undefined,
): CompositeKey | null {
    if (!recordOrKey) return null;
    return resolveCompositeKeyFromInput(entityInfo, recordOrKey);
}

function resolveCompositeKeyFromInput(
    entityInfo: EntityInfo | null | undefined,
    input: CompositeKey | Record<string, unknown> | string,
): CompositeKey | null {
    const pkFields = entityInfo?.PrimaryKeys ?? [];
    const pkByLower = new Map<string, EntityFieldInfo>();
    for (const pk of pkFields) {
        pkByLower.set(pk.Name.toLowerCase(), pk);
    }

    if (input instanceof CompositeKey) {
        if (input.KeyValuePairs.length === 0) return null;
        if (pkFields.length > 0 && !validateCompositeKeyPairs(input.KeyValuePairs, pkByLower)) {
            return null;
        }
        return input;
    }

    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (!trimmed) return null;

        if (trimmed.includes('||') || trimmed.includes('|')) {
            const parsed = CompositeKey.FromURLSegment(entityInfo, trimmed);
            if (parsed.KeyValuePairs.length > 0) {
                if (pkFields.length > 0 && !validateCompositeKeyPairs(parsed.KeyValuePairs, pkByLower)) {
                    return null;
                }
                return parsed;
            }
        }

        if (pkFields.length === 1) {
            if (!IsValidPrimaryKeyValueForField(pkFields[0], trimmed)) {
                return null;
            }
            const ck = new CompositeKey();
            ck.KeyValuePairs = [new KeyValuePair(pkFields[0].Name, trimmed)];
            return ck;
        }

        if (pkFields.length === 0) {
            const ck = new CompositeKey();
            ck.KeyValuePairs = [new KeyValuePair('RecordKey', trimmed)];
            return ck;
        }

        return null;
    }

    if (isPlainRecord(input)) {
        if (pkFields.length > 0) {
            const pairs: KeyValuePair[] = [];
            for (const pk of pkFields) {
                const val = findRecordFieldCaseInsensitive(input, pk.Name);
                if (!IsValidPrimaryKeyValueForField(pk, val)) {
                    return null;
                }
                pairs.push(new KeyValuePair(pk.Name, val));
            }
            const ck = new CompositeKey();
            ck.KeyValuePairs = pairs;
            return ck;
        }
        return null;
    }

    return null;
}

function validateCompositeKeyPairs(
    pairs: readonly KeyValuePair[],
    pkByLower: ReadonlyMap<string, EntityFieldInfo>,
): boolean {
    if (pairs.length !== pkByLower.size) {
        return false;
    }
    const matched = new Set<string>();
    for (const pair of pairs) {
        const keyLower = pair.FieldName.toLowerCase();
        const field = pkByLower.get(keyLower);
        if (!field || !IsValidPrimaryKeyValueForField(field, pair.Value)) {
            return false;
        }
        matched.add(keyLower);
    }
    return matched.size === pkByLower.size;
}

function buildEntityIdAliases(entityInfo: EntityInfo): string[] {
    const aliases = new Set<string>();
    const rawName = entityInfo.Name.includes(':')
        ? entityInfo.Name.slice(entityInfo.Name.indexOf(':') + 1).trim()
        : entityInfo.Name.trim();
    const cleaned = rawName.replace(/[^A-Za-z0-9]/g, '');
    if (cleaned) {
        aliases.add(`${cleaned}ID`);
        // Simple English singularization for common plural entity names (e.g. "AI Agents" -> "AIAgentID", "Entities" -> "EntityID", "People" -> "PersonID")
        if (cleaned.toLowerCase().endsWith('ies') && cleaned.length > 3) {
            aliases.add(`${cleaned.slice(0, -3)}yID`);
        } else if (cleaned.toLowerCase().endsWith('people')) {
            aliases.add(`${cleaned.slice(0, -6)}PersonID`);
        } else if (cleaned.endsWith('s') && !cleaned.endsWith('ss') && cleaned.length > 2) {
            aliases.add(`${cleaned.slice(0, -1)}ID`);
        }
    }
    return [...aliases];
}

function findRecordFieldCaseInsensitive(record: Record<string, unknown>, fieldName: string): unknown {
    if (fieldName in record) {
        return record[fieldName];
    }
    const targetLower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(record)) {
        if (k.toLowerCase() === targetLower) {
            return v;
        }
    }
    return undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof CompositeKey);
}

function toPropertyValue(value: unknown): PropertyValue | undefined {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        if (typeof value === 'number' && !Number.isFinite(value)) {
            return undefined;
        }
        return value;
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value.toISOString();
    }
    return undefined;
}
