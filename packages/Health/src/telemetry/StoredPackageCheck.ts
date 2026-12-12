import { createHash } from 'node:crypto';
import { CONSENT_TIER_RANK, ConsentTierSatisfies, type ConsentTier } from './BaseTelemetrySink';
import type { BaseTelemetryPayloadProvider, TelemetryTableSchema } from './BaseTelemetryPayloadProvider';
import type { TelemetryPackage, TelemetryPackagePayload } from './ShareLayerPackager';
import {
    ValidateTelemetryRecord,
    HEALTH_REPORT_SHARE_SCHEMA,
    DAILY_USAGE_SHARE_SCHEMA,
    MINUTE_USAGE_SHARE_SCHEMA,
    FEATURE_USAGE_SHARE_SCHEMA,
    type TelemetrySchema,
} from './TelemetrySchemaDsl';

/** A queued package as the send job reads it from the queue. */
export interface StoredPackageInput {
    ConsentTier: ConsentTier;
    PayloadJSON: string;
    PayloadHash: string;
}

/** The result of checking a stored package: the package to send, or the reason it cannot be sent. */
export type StoredPackageCheckResult = { Valid: true; Package: TelemetryPackage } | { Valid: false; Reason: string };

type JSONObject = Record<string, unknown>;

const PAYLOAD_KEYS: ReadonlySet<string> = new Set(['ConsentTier', 'GeneratedAtIso', 'HealthSignals', 'AggregatedUsage', 'FeatureUsage', 'Sections']);
const SECTION_KEYS: ReadonlySet<string> = new Set(['SchemaVersion', 'WindowEndIso', 'Tables', 'DroppedRowCount']);
const WINDOW_END_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/;

/** At tiers below Tier 3 the usage buckets are floored to the UTC day. */
const DAY_USAGE_BUCKET_SCHEMA: TelemetrySchema<object> = { ...MINUTE_USAGE_SHARE_SCHEMA, BucketStartIso: { kind: 'date_bucket', granularity: 'day' } };

function isObject(value: unknown): value is JSONObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when the value is a time in the exact form `Date#toISOString` gives. */
function isExactISOTime(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const time = new Date(value);
    return !Number.isNaN(time.getTime()) && time.toISOString() === value;
}

function hasOnlyKeys(value: JSONObject, allowed: ReadonlySet<string>): boolean {
    return Object.keys(value).every((key) => allowed.has(key));
}

/** True when the value is an array and every element passes the schema. */
function rowsValid(schema: TelemetrySchema<object> | TelemetryTableSchema, rows: unknown): boolean {
    return Array.isArray(rows) && rows.every((row) => isObject(row) && ValidateTelemetryRecord<object>(schema, row).Valid);
}

function sha256Hex(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

function checkHealthSignals(value: unknown, tier: ConsentTier): string | null {
    if (value === undefined) return null;
    if (!ConsentTierSatisfies(tier, 'HealthOnly')) return 'Health signals are not allowed at the package tier.';
    if (!isObject(value) || !hasOnlyKeys(value, new Set(['Buckets']))) return 'Health signals have an unknown shape.';
    return rowsValid(HEALTH_REPORT_SHARE_SCHEMA, value.Buckets) ? null : 'A health signal row does not match its schema.';
}

function checkAggregatedUsage(value: unknown, tier: ConsentTier): string | null {
    if (value === undefined) return null;
    if (!ConsentTierSatisfies(tier, 'HealthAndAggregatedUsage')) return 'Usage rows are not allowed at the package tier.';
    if (!isObject(value) || !hasOnlyKeys(value, new Set(['Buckets', 'DailyBuckets']))) return 'Usage rows have an unknown shape.';
    const bucketSchema = ConsentTierSatisfies(tier, 'HealthAndMetadataEvents') ? MINUTE_USAGE_SHARE_SCHEMA : DAY_USAGE_BUCKET_SCHEMA;
    if (!rowsValid(bucketSchema, value.Buckets)) return 'A usage row does not match its schema.';
    if (value.DailyBuckets !== undefined && !rowsValid(DAILY_USAGE_SHARE_SCHEMA, value.DailyBuckets)) return 'A daily usage row does not match its schema.';
    return null;
}

function checkFeatureUsage(value: unknown, tier: ConsentTier): string | null {
    if (value === undefined) return null;
    if (!ConsentTierSatisfies(tier, 'HealthAndAggregatedUsage')) return 'Feature usage rows are not allowed at the package tier.';
    if (!isObject(value) || !hasOnlyKeys(value, new Set(['DailyBuckets']))) return 'Feature usage rows have an unknown shape.';
    return rowsValid(FEATURE_USAGE_SHARE_SCHEMA, value.DailyBuckets) ? null : 'A feature usage row does not match its schema.';
}

function checkSectionTables(value: unknown, provider: BaseTelemetryPayloadProvider): string | null {
    if (!isObject(value)) return `Section '${provider.SectionKey}' has no tables.`;
    for (const [table, rows] of Object.entries(value)) {
        const schema = provider.Tables[table];
        if (!schema) return `Section '${provider.SectionKey}' has an undeclared table '${table}'.`;
        if (!rowsValid(schema, rows)) return `A row of '${provider.SectionKey}.${table}' does not match its schema.`;
    }
    return null;
}

function checkSection(key: string, value: unknown, tier: ConsentTier, providers: ReadonlyMap<string, BaseTelemetryPayloadProvider>): string | null {
    const provider = providers.get(key);
    if (!provider) return `Section '${key}' has no registered provider.`;
    if (!ConsentTierSatisfies(tier, provider.RequiredConsentTier)) return `Section '${key}' is not allowed at the package tier.`;
    if (!isObject(value) || !hasOnlyKeys(value, SECTION_KEYS)) return `Section '${key}' has an unknown shape.`;
    if (value.SchemaVersion !== provider.SchemaVersion) return `Section '${key}' has schema version ${String(value.SchemaVersion)}, not ${provider.SchemaVersion}.`;
    if (typeof value.WindowEndIso !== 'string' || !WINDOW_END_PATTERN.test(value.WindowEndIso)) return `Section '${key}' has no valid window end.`;
    const dropped = value.DroppedRowCount;
    if (typeof dropped !== 'number' || !Number.isInteger(dropped) || dropped < 0) return `Section '${key}' has no valid dropped row count.`;
    return checkSectionTables(value.Tables, provider);
}

function checkSections(value: unknown, tier: ConsentTier, providers: ReadonlyMap<string, BaseTelemetryPayloadProvider>): string | null {
    if (value === undefined) return null;
    if (!isObject(value)) return 'Sections have an unknown shape.';
    for (const [key, section] of Object.entries(value)) {
        const reason = checkSection(key, section, tier, providers);
        if (reason) return reason;
    }
    return null;
}

function checkHeader(payload: JSONObject, tier: ConsentTier): string | null {
    if (!hasOnlyKeys(payload, PAYLOAD_KEYS)) return 'The package has a field the payload does not declare.';
    if (payload.ConsentTier !== tier) return 'The package tier is not the tier of its queue row.';
    if (!isExactISOTime(payload.GeneratedAtIso)) return 'The package has no valid build time.';
    return null;
}

/** The first reason the payload cannot be sent, or null when every part passes its schema. */
function payloadProblem(payload: JSONObject, tier: ConsentTier, providers: ReadonlyMap<string, BaseTelemetryPayloadProvider>): string | null {
    return checkHeader(payload, tier)
        ?? checkHealthSignals(payload.HealthSignals, tier)
        ?? checkAggregatedUsage(payload.AggregatedUsage, tier)
        ?? checkFeatureUsage(payload.FeatureUsage, tier)
        ?? checkSections(payload.Sections, tier, providers);
}

function isPayload(value: JSONObject, tier: ConsentTier, providers: ReadonlyMap<string, BaseTelemetryPayloadProvider>, problems: string[]): value is JSONObject & TelemetryPackagePayload {
    const problem = payloadProblem(value, tier, providers);
    if (problem) problems.push(problem);
    return problem === null;
}

function parseJSON(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * Checks a stored package before it is signed and sent. The JSON must match the stored SHA-256,
 * the package tier must be the queue row tier, and every part must pass the schema the packager
 * built it with: the core health and usage rows, and each provider section of a registered
 * provider that the tier allows.
 */
export function CheckStoredPackage(item: StoredPackageInput, providers: readonly BaseTelemetryPayloadProvider[]): StoredPackageCheckResult {
    if (item.ConsentTier === 'Off' || !Object.prototype.hasOwnProperty.call(CONSENT_TIER_RANK, item.ConsentTier)) {
        return { Valid: false, Reason: 'The queue row has no tier that allows sending.' };
    }
    if (sha256Hex(item.PayloadJSON) !== item.PayloadHash.trim().toLowerCase()) {
        return { Valid: false, Reason: 'The stored package does not match its hash.' };
    }
    const parsed = parseJSON(item.PayloadJSON);
    if (!isObject(parsed)) return { Valid: false, Reason: 'The stored package could not be read.' };
    const byKey = new Map(providers.map((p) => [p.SectionKey, p]));
    const problems: string[] = [];
    if (!isPayload(parsed, item.ConsentTier, byKey, problems)) return { Valid: false, Reason: problems[0] };
    return { Valid: true, Package: { Payload: parsed, PayloadJson: item.PayloadJSON, PayloadHashHex: item.PayloadHash } };
}
