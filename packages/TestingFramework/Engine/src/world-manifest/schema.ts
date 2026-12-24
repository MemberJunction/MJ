/**
 * @fileoverview Pure validator, additive OpenApp DAG composer, and `{{world.*}}`
 * template variable resolver for WorldManifest documents.
 * Browser-safe: contains zero Node.js built-in imports.
 * @module @memberjunction/testing-engine
 */

import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    WORLD_MANIFEST_SCHEMA_VERSION,
    type ComposeWorldManifestsOptions,
    type ResolveWorldVariablesOptions,
    type WorldManifest,
    type WorldManifestIdentity,
    type WorldManifestLayer,
    type WorldManifestRecord,
    type WorldManifestSecurityExpectation,
    type WorldManifestSecurityOperation,
    type WorldManifestUiCoverageEntry,
    type WorldManifestValidationResult,
} from './types';

const VALID_SECURITY_OPERATIONS: ReadonlySet<string> = new Set<WorldManifestSecurityOperation>([
    'read',
    'create',
    'update',
    'delete',
    'execute',
]);

const VALID_SECURITY_EXPECTS: ReadonlySet<string> = new Set(['allow', 'deny']);

const WORLD_PLACEHOLDER_PATTERN = /\{\{\s*world\.([A-Za-z0-9_.-]+)\s*\}\}/g;
const GIT_SHA_PATTERN = /^[0-9a-fA-F]{40}$/;
const APP_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Error thrown when `{{world.*}}` resolution encounters a missing key in strict mode. */
export class WorldVariableError extends Error {
    public readonly VariablePath: string;

    constructor(variablePath: string, message: string) {
        super(message);
        this.name = 'WorldVariableError';
        this.VariablePath = variablePath;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isValidGitSha(value: unknown): value is string {
    return typeof value === 'string' && GIT_SHA_PATTERN.test(value);
}

function isValidAppSlug(value: unknown): value is string {
    return typeof value === 'string' && APP_SLUG_PATTERN.test(value);
}

function validateLayer(value: unknown, pathLabel: string, errors: string[]): value is WorldManifestLayer {
    if (!isRecord(value)) {
        errors.push(`${pathLabel} must be an object`);
        return false;
    }
    const startLen = errors.length;
    if (!isValidAppSlug(value.AppSlug)) {
        errors.push(`${pathLabel}.AppSlug must be a canonical lowercase slug matching ${APP_SLUG_PATTERN.source}`);
    }
    if (!isNonEmptyString(value.Version)) {
        errors.push(`${pathLabel}.Version must be a non-empty string`);
    }
    if (!isValidGitSha(value.GitSha)) {
        errors.push(`${pathLabel}.GitSha must be a 40-character hexadecimal git commit SHA`);
    }
    if (typeof value.HasNewCommitsSincePriorEdge !== 'boolean') {
        errors.push(`${pathLabel}.HasNewCommitsSincePriorEdge must be a boolean`);
    }
    if (!Array.isArray(value.DependsOn) || !value.DependsOn.every(isValidAppSlug)) {
        errors.push(`${pathLabel}.DependsOn must be an array of canonical lowercase slugs matching ${APP_SLUG_PATTERN.source}`);
    }
    return errors.length === startLen;
}

function validateIdentities(value: unknown, errors: string[]): void {
    if (!isRecord(value)) {
        errors.push('Identities must be an object');
        return;
    }
    for (const [key, entry] of Object.entries(value)) {
        const prefix = `Identities.${key}`;
        if (!isRecord(entry)) {
            errors.push(`${prefix} must be an object`);
            continue;
        }
        if (!isNonEmptyString(entry.UserId) || !IsValidUUID(entry.UserId)) {
            errors.push(`${prefix}.UserId must be a valid UUID`);
        }
        if (!isNonEmptyString(entry.Email)) {
            errors.push(`${prefix}.Email must be a non-empty string`);
        }
        if (!isValidAppSlug(entry.AppSlug)) {
            errors.push(`${prefix}.AppSlug must be a canonical lowercase slug matching ${APP_SLUG_PATTERN.source}`);
        }
        if (entry.RoleNames !== undefined && (!Array.isArray(entry.RoleNames) || !entry.RoleNames.every(isNonEmptyString))) {
            errors.push(`${prefix}.RoleNames must be an array of non-empty strings`);
        }
        if (entry.TenantKey !== undefined && typeof entry.TenantKey !== 'string') {
            errors.push(`${prefix}.TenantKey must be a string`);
        }
        if (entry.Description !== undefined && typeof entry.Description !== 'string') {
            errors.push(`${prefix}.Description must be a string`);
        }
    }
}

function validateKeyFields(value: unknown, prefix: string, errors: string[]): void {
    if (value === undefined) {
        return;
    }
    if (!isRecord(value)) {
        errors.push(`${prefix}.KeyFields must be an object`);
        return;
    }
    for (const [fk, fv] of Object.entries(value)) {
        const t = typeof fv;
        if (fv !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
            errors.push(`${prefix}.KeyFields.${fk} must be a string, number, boolean, or null`);
        }
    }
}

function validateRecords(value: unknown, errors: string[]): void {
    if (!isRecord(value)) {
        errors.push('Records must be an object');
        return;
    }
    for (const [key, entry] of Object.entries(value)) {
        const prefix = `Records.${key}`;
        if (!isRecord(entry)) {
            errors.push(`${prefix} must be an object`);
            continue;
        }
        if (!isNonEmptyString(entry.Entity)) {
            errors.push(`${prefix}.Entity must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.Id)) {
            errors.push(`${prefix}.Id must be a non-empty string`);
        }
        if (!isValidAppSlug(entry.AppSlug)) {
            errors.push(`${prefix}.AppSlug must be a canonical lowercase slug matching ${APP_SLUG_PATTERN.source}`);
        }
        if (entry.CreatedByTestId !== undefined && !isNonEmptyString(entry.CreatedByTestId)) {
            errors.push(`${prefix}.CreatedByTestId must be a non-empty string`);
        }
        if (entry.Scratch !== undefined && typeof entry.Scratch !== 'boolean') {
            errors.push(`${prefix}.Scratch must be a boolean`);
        }
        validateKeyFields(entry.KeyFields, prefix, errors);
    }
}

function validateSecurityExpectations(value: unknown, errors: string[]): void {
    if (!Array.isArray(value)) {
        errors.push('SecurityExpectations must be an array');
        return;
    }
    value.forEach((item, index) => {
        const prefix = `SecurityExpectations[${index}]`;
        if (!isRecord(item)) {
            errors.push(`${prefix} must be an object`);
            return;
        }
        if (!isNonEmptyString(item.Identity)) {
            errors.push(`${prefix}.Identity must be a non-empty string`);
        }
        if (!isNonEmptyString(item.Entity)) {
            errors.push(`${prefix}.Entity must be a non-empty string`);
        }
        if (item.Field !== undefined && !isNonEmptyString(item.Field)) {
            errors.push(`${prefix}.Field must be a non-empty string`);
        }
        if (typeof item.Operation !== 'string' || !VALID_SECURITY_OPERATIONS.has(item.Operation)) {
            errors.push(`${prefix}.Operation must be one of: ${[...VALID_SECURITY_OPERATIONS].join(', ')}`);
        }
        if (typeof item.Expect !== 'string' || !VALID_SECURITY_EXPECTS.has(item.Expect)) {
            errors.push(`${prefix}.Expect must be 'allow' or 'deny'`);
        }
    });
}

function validateUiCoverageMap(value: unknown, errors: string[]): void {
    if (!Array.isArray(value)) {
        errors.push('UiCoverageMap must be an array');
        return;
    }
    value.forEach((item, index) => {
        const prefix = `UiCoverageMap[${index}]`;
        if (!isRecord(item)) {
            errors.push(`${prefix} must be an object`);
            return;
        }
        if (!isNonEmptyString(item.AppName)) {
            errors.push(`${prefix}.AppName must be a non-empty string`);
        }
        if (item.DashboardOrResource !== undefined && !isNonEmptyString(item.DashboardOrResource)) {
            errors.push(`${prefix}.DashboardOrResource must be a non-empty string`);
        }
        if (!Array.isArray(item.RequiredTestIds) || !item.RequiredTestIds.every(isNonEmptyString)) {
            errors.push(`${prefix}.RequiredTestIds must be an array of non-empty strings`);
        }
    });
}

/**
 * Validates an untrusted JSON payload against the {@link WorldManifest} v1 schema.
 */
export function ValidateWorldManifest(input: unknown): WorldManifestValidationResult {
    const errors: string[] = [];
    if (!isRecord(input)) {
        return { Valid: false, Errors: ['WorldManifest must be a JSON object'] };
    }
    if (input.SchemaVersion !== WORLD_MANIFEST_SCHEMA_VERSION) {
        errors.push(`SchemaVersion must be ${WORLD_MANIFEST_SCHEMA_VERSION}`);
    }
    validateLayer(input.Layer, 'Layer', errors);
    validateIdentities(input.Identities, errors);
    validateRecords(input.Records, errors);
    validateSecurityExpectations(input.SecurityExpectations, errors);
    validateUiCoverageMap(input.UiCoverageMap, errors);
    if (input.Layers !== undefined) {
        if (!Array.isArray(input.Layers)) {
            errors.push('Layers must be an array when present');
        } else {
            input.Layers.forEach((layer, idx) => validateLayer(layer, `Layers[${idx}]`, errors));
        }
    }
    if (!isNonEmptyString(input.GeneratedAt) || Number.isNaN(Date.parse(input.GeneratedAt))) {
        errors.push('GeneratedAt must be a valid ISO-8601 timestamp string');
    }
    if (errors.length > 0) {
        return { Valid: false, Errors: errors };
    }
    return {
        Valid: true,
        Errors: [],
        Manifest: input as unknown as WorldManifest,
    };
}

function cloneLayer(layer: WorldManifestLayer): WorldManifestLayer {
    return {
        ...layer,
        DependsOn: [...layer.DependsOn],
    };
}

function cloneIdentity(identity: WorldManifestIdentity): WorldManifestIdentity {
    return {
        ...identity,
        ...(identity.RoleNames ? { RoleNames: [...identity.RoleNames] } : {}),
    };
}

function cloneRecord(record: WorldManifestRecord): WorldManifestRecord {
    return {
        ...record,
        ...(record.KeyFields ? { KeyFields: { ...record.KeyFields } } : {}),
    };
}

function sortLayersTopologically(layers: readonly WorldManifestLayer[]): WorldManifestLayer[] {
    const bySlug = new Map<string, WorldManifestLayer>();
    for (const layer of layers) {
        bySlug.set(layer.AppSlug, layer);
    }

    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const layer of layers) {
        inDegree.set(layer.AppSlug, 0);
        dependents.set(layer.AppSlug, []);
    }

    for (const layer of layers) {
        for (const dep of layer.DependsOn) {
            if (!bySlug.has(dep)) {
                continue; // Allow external upstream dependency reference if not bundled in subset
            }
            dependents.get(dep)?.push(layer.AppSlug);
            inDegree.set(layer.AppSlug, (inDegree.get(layer.AppSlug) ?? 0) + 1);
        }
    }

    const ready = [...inDegree.entries()]
        .filter(([, deg]) => deg === 0)
        .map(([slug]) => slug)
        .sort();
    const ordered: WorldManifestLayer[] = [];

    while (ready.length > 0) {
        const slug = ready.shift() as string;
        ordered.push(cloneLayer(bySlug.get(slug) as WorldManifestLayer));
        for (const child of dependents.get(slug) ?? []) {
            const nextDeg = (inDegree.get(child) ?? 1) - 1;
            inDegree.set(child, nextDeg);
            if (nextDeg === 0) {
                ready.push(child);
                ready.sort();
            }
        }
    }

    if (ordered.length !== layers.length) {
        const remaining = layers
            .map(l => l.AppSlug)
            .filter(slug => !ordered.some(o => o.AppSlug === slug));
        throw new Error(`Cycle detected in WorldManifest layer dependencies involving: ${remaining.join(', ')}`);
    }

    return ordered;
}

function mergeIdentities(
    target: Record<string, WorldManifestIdentity>,
    incoming: Record<string, WorldManifestIdentity>,
    sourceSlug: string,
): void {
    for (const [key, identity] of Object.entries(incoming)) {
        const existing = target[key];
        if (existing && !UUIDsEqual(existing.UserId, identity.UserId)) {
            throw new Error(
                `Identity UUID mismatch for '${key}': layer '${existing.AppSlug}' defines ${existing.UserId}, ` +
                `but layer '${sourceSlug}' defines ${identity.UserId}`
            );
        }
        if (!existing) {
            target[key] = cloneIdentity(identity);
        }
    }
}

function mergeRecords(
    target: Record<string, WorldManifestRecord>,
    incoming: Record<string, WorldManifestRecord>,
    sourceSlug: string,
    overwriteLayers: boolean,
): void {
    for (const [key, record] of Object.entries(incoming)) {
        const existing = target[key];
        if (!existing) {
            target[key] = cloneRecord(record);
            continue;
        }
        const sameEntity = existing.Entity === record.Entity;
        const sameId = UUIDsEqual(existing.Id, record.Id) || existing.Id === record.Id;
        if (sameEntity && sameId) {
            continue;
        }
        if (!overwriteLayers) {
            throw new Error(
                `Record conflict for '${key}': layer '${existing.AppSlug}' defines ${existing.Entity}(${existing.Id}), ` +
                `but layer '${sourceSlug}' defines ${record.Entity}(${record.Id})`
            );
        }
        target[key] = cloneRecord(record);
    }
}

function mergeUiCoverage(
    existing: WorldManifestUiCoverageEntry[],
    incoming: readonly WorldManifestUiCoverageEntry[],
): void {
    for (const entry of incoming) {
        const match = existing.find(
            e => e.AppName === entry.AppName && (e.DashboardOrResource ?? '') === (entry.DashboardOrResource ?? '')
        );
        if (!match) {
            existing.push({
                AppName: entry.AppName,
                ...(entry.DashboardOrResource ? { DashboardOrResource: entry.DashboardOrResource } : {}),
                RequiredTestIds: [...new Set(entry.RequiredTestIds)].sort(),
            });
            continue;
        }
        match.RequiredTestIds = [...new Set([...match.RequiredTestIds, ...entry.RequiredTestIds])].sort();
    }
}

function dedupeSecurityExpectations(
    items: readonly WorldManifestSecurityExpectation[],
): WorldManifestSecurityExpectation[] {
    const seen = new Set<string>();
    const out: WorldManifestSecurityExpectation[] = [];
    for (const item of items) {
        const key = `${item.Identity}|${item.Entity}|${item.Field ?? ''}|${item.Operation}|${item.Expect}`;
        if (!seen.has(key)) {
            seen.add(key);
            out.push({ ...item });
        }
    }
    return out;
}

/**
 * Composes multiple layer {@link WorldManifest} documents into a single immutable,
 * topologically ordered manifest.
 *
 * Enforces:
 * - No duplicate layer `AppSlug` unless `OverwriteLayers: true`
 * - No identity UUID mismatch across layers (case-insensitive via `UUIDsEqual`)
 * - Preserves upstream records and rejects conflicting record definitions unless `OverwriteLayers: true`
 * - Appends `Layers` in deterministic topological DAG order
 */
export function ComposeWorldManifests(
    manifests: readonly WorldManifest[],
    options?: ComposeWorldManifestsOptions,
): WorldManifest {
    if (manifests.length === 0) {
        throw new Error('ComposeWorldManifests requires at least one manifest');
    }
    const overwriteLayers = options?.OverwriteLayers === true;
    const layerMap = new Map<string, WorldManifestLayer>();
    const identities: Record<string, WorldManifestIdentity> = {};
    const records: Record<string, WorldManifestRecord> = {};
    const securityExpectations: WorldManifestSecurityExpectation[] = [];
    const uiCoverageMap: WorldManifestUiCoverageEntry[] = [];
    let latestGeneratedAt = manifests[0].GeneratedAt;

    for (const manifest of manifests) {
        const validation = ValidateWorldManifest(manifest);
        if (!validation.Valid) {
            throw new Error(`Invalid WorldManifest for layer '${manifest?.Layer?.AppSlug ?? 'unknown'}': ${validation.Errors.join('; ')}`);
        }

        const slug = manifest.Layer.AppSlug;
        if (layerMap.has(slug) && !overwriteLayers) {
            throw new Error(`Duplicate WorldManifest layer conflict for AppSlug '${slug}' (pass OverwriteLayers: true to replace)`);
        }
        layerMap.set(slug, cloneLayer(manifest.Layer));
        for (const extraLayer of manifest.Layers ?? []) {
            if (!layerMap.has(extraLayer.AppSlug) || overwriteLayers) {
                layerMap.set(extraLayer.AppSlug, cloneLayer(extraLayer));
            }
        }

        mergeIdentities(identities, manifest.Identities, slug);
        mergeRecords(records, manifest.Records, slug, overwriteLayers);
        securityExpectations.push(...manifest.SecurityExpectations);
        mergeUiCoverage(uiCoverageMap, manifest.UiCoverageMap);

        if (Date.parse(manifest.GeneratedAt) > Date.parse(latestGeneratedAt)) {
            latestGeneratedAt = manifest.GeneratedAt;
        }
    }

    const orderedLayers = sortLayersTopologically([...layerMap.values()]);
    const composed: WorldManifest = {
        SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
        Layer: cloneLayer(orderedLayers[orderedLayers.length - 1]),
        Identities: identities,
        Records: records,
        SecurityExpectations: dedupeSecurityExpectations(securityExpectations),
        UiCoverageMap: uiCoverageMap,
        Layers: orderedLayers,
        GeneratedAt: latestGeneratedAt,
    };
    return composed;
}

function getCaseInsensitiveProp(obj: Record<string, unknown>, key: string): unknown {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return obj[key];
    }
    const lower = key.toLowerCase();
    const matched = Object.keys(obj).find(k => k.toLowerCase() === lower);
    return matched !== undefined ? obj[matched] : undefined;
}

function resolveDottedKeyFromFlatMap(
    map: Record<string, unknown>,
    segments: readonly string[],
): { Found: boolean; Value: unknown } {
    // Try longest matching flat dotted key first (supports keys like "world.mj.queries.revenueByRegion" or "queries.revenueByRegion")
    const full = segments.join('.');
    const prefixed = `world.${full}`;
    if (Object.prototype.hasOwnProperty.call(map, prefixed)) {
        return { Found: true, Value: map[prefixed] };
    }
    if (Object.prototype.hasOwnProperty.call(map, full)) {
        return { Found: true, Value: map[full] };
    }
    for (let len = segments.length - 1; len >= 1; len--) {
        const candidate = segments.slice(0, len).join('.');
        const prefixedCandidate = `world.${candidate}`;
        const keyToUse = Object.prototype.hasOwnProperty.call(map, prefixedCandidate)
            ? prefixedCandidate
            : Object.prototype.hasOwnProperty.call(map, candidate)
                ? candidate
                : undefined;
        if (keyToUse !== undefined) {
            let current: unknown = map[keyToUse];
            for (const prop of segments.slice(len)) {
                if (!isRecord(current)) {
                    return { Found: false, Value: undefined };
                }
                current = getCaseInsensitiveProp(current, prop);
            }
            return { Found: current !== undefined, Value: current };
        }
    }
    return { Found: false, Value: undefined };
}

function resolveWorldPath(dottedPath: string, manifest: WorldManifest): unknown {
    const segments = dottedPath.split('.').filter(s => s.length > 0);
    if (segments.length === 0) {
        return undefined;
    }

    const head = segments[0].toLowerCase();
    const rest = segments.slice(1);

    if (head === 'identities' && rest.length > 0) {
        const match = resolveDottedKeyFromFlatMap(manifest.Identities, rest);
        if (!match.Found) {
            return undefined;
        }
        return isRecord(match.Value) ? match.Value.UserId : match.Value;
    }

    if (head === 'records' && rest.length > 0) {
        const match = resolveDottedKeyFromFlatMap(manifest.Records, rest);
        if (!match.Found) {
            return undefined;
        }
        return isRecord(match.Value) ? match.Value.Id : match.Value;
    }

    if (head === 'layer' && rest.length > 0) {
        let current: unknown = manifest.Layer;
        for (const seg of rest) {
            if (!isRecord(current)) {
                return undefined;
            }
            current = getCaseInsensitiveProp(current, seg);
        }
        return current;
    }

    if (head === 'schemaversion' && rest.length === 0) {
        return manifest.SchemaVersion;
    }

    if (head === 'generatedat' && rest.length === 0) {
        return manifest.GeneratedAt;
    }

    return undefined;
}

/**
 * Resolves `{{world.<dotted.path>}}` placeholders in `template` against `manifest`.
 *
 * Supports:
 * - `{{world.identities.<key>}}` → resolves to `UserId`
 * - `{{world.identities.<key>.<field>}}` → resolves to `UserId`, `Email`, `AppSlug`, etc. (case-insensitive field names)
 * - `{{world.records.<key>}}` → resolves to `Id` (supports dotted record keys such as `world.mj.queries.revenueByRegion`)
 * - `{{world.records.<key>.<field>}}` → resolves to `Id`, `Entity`, `KeyFields.<name>`, etc.
 * - `{{world.layer.<field>}}`, `{{world.schemaVersion}}`, `{{world.generatedAt}}`
 *
 * Throws {@link WorldVariableError} on missing keys when `Strict` is true (default).
 */
export function ResolveWorldVariables(
    template: string,
    manifest: WorldManifest,
    options?: ResolveWorldVariablesOptions,
): string {
    const strict = options?.Strict ?? true;
    return template.replace(WORLD_PLACEHOLDER_PATTERN, (rawMatch, dottedPath: string) => {
        const resolved = resolveWorldPath(dottedPath, manifest);
        if (resolved === undefined || resolved === null) {
            if (strict) {
                throw new WorldVariableError(
                    `world.${dottedPath}`,
                    `Unresolved world manifest variable '{{world.${dottedPath}}}' (available top-level namespaces: identities, records, layer, schemaVersion, generatedAt)`
                );
            }
            return rawMatch;
        }
        if (typeof resolved === 'object') {
            return JSON.stringify(resolved);
        }
        return String(resolved);
    });
}
