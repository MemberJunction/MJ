/**
 * @fileoverview Strict, fail-closed adapter from MemberJunction `.mjdiag` diagnostic bundles
 * (`@memberjunction/diagnostics`) into PII-scrubbed evidence records suitable for Eval Architect
 * proposal drafting.
 *
 * Reuses `@memberjunction/diagnostics` schemas and `VerifyBundleArchive` / `ParseBundleDataFromArchive`
 * directly — zero parallel bundle format. All extracted prompts, traces, logs, SQL entries,
 * breadcrumbs, findings, and contributor payloads pass through A-S1's `PIIScrubber` and fail
 * closed if post-scrub verification (`VerifyClean`) does not pass.
 *
 * @module @memberjunction/testing-engine
 */

import { createHash } from 'node:crypto';
import {
    ParseBundleDataFromArchive,
    VerifyBundleArchive,
    type ArchiveVerificationReasonCode,
    type BundleArchiveVerificationResult,
    type DiagnosticBreadcrumb,
    type DiagnosticBundleData,
    type DiagnosticBundleManifest,
    type DiagnosticFinding,
    type DiagnosticFindingCategory,
    type DiagnosticFindingSeverity,
    type DiagnosticLogEntry,
    type DiagnosticServerSpanEntry,
    type DiagnosticSqlEntry,
    type VerifyBundleArchiveOptions,
} from '@memberjunction/diagnostics';
import type {
    EvalProposalRedactionProof,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import {
    CreateDefaultRedactionProfile,
    PIIScrubber,
    type RedactionProfile,
} from '../replay/pii-scrubber';

/** Default compressed `.mjdiag` size ceiling (matches `@memberjunction/diagnostics`). */
export const DEFAULT_MJDIAG_MAX_COMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MiB matches VerifyBundleArchive default
/** Default uncompressed `.mjdiag` size ceiling (matches `@memberjunction/diagnostics`). */
export const DEFAULT_MJDIAG_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB matches VerifyBundleArchive default
/** Default compression ratio limit blocking zip bombs (matches `@memberjunction/diagnostics`). */
export const DEFAULT_MJDIAG_MAX_COMPRESSION_RATIO = 25; // 25:1 ratio ceiling matches VerifyBundleArchive default
/** Default archive entry count limit (matches `@memberjunction/diagnostics`). */
export const DEFAULT_MJDIAG_MAX_ENTRIES = 128; // 128 entry ceiling matches VerifyBundleArchive default
/** Default maximum nesting depth accepted for JSON payloads inside diagnostic bundles. */
export const DEFAULT_MJDIAG_MAX_JSON_DEPTH = 24; // Bounds recursive parsing/scrubbing depth for untrusted bundles
/** Default cap on extracted items per category when adapting a bundle into proposal signals. */
export const DEFAULT_MJDIAG_MAX_EXTRACTED_ITEMS = 200; // Bounds draft proposal fan-out from large diagnostic captures

/** Fail-closed rejection codes emitted by {@link AdaptMjdiagArchive} and {@link AdaptMjdiagBundleData}. */
export type MjdiagAdapterErrorCode =
    | 'INVALID_ARCHIVE'
    | 'OVERSIZED_BUNDLE'
    | 'ZIP_BOMB'
    | 'UNSAFE_ENTRY'
    | 'SCHEMA_INVALID'
    | 'UNTRUSTED_PAYLOAD'
    | 'REDACTION_FAILED';

/** Options controlling `.mjdiag` verification limits and PII scrubbing profile. */
export interface MjdiagAdapterOptions {
    ArchiveLimits?: VerifyBundleArchiveOptions;
    MaxJsonDepth?: number;
    MaxExtractedItems?: number;
    RedactionProfile?: RedactionProfile;
}

/** Sanitized finding extracted from `findings.json`. */
export interface SanitizedMjdiagFinding {
    Id: string;
    Severity: DiagnosticFinding['severity'];
    Category: DiagnosticFinding['category'];
    Title: string;
    Summary: string;
    Recommendation: string;
    Evidence: RunTapeValue;
    RelatedTraceIds: string[];
}

/** Sanitized error span extracted from `server/traces.ndjson`. */
export interface SanitizedMjdiagTraceSpan {
    TraceId: string;
    SpanId: string;
    ParentSpanId?: string;
    Name: string;
    Layer: DiagnosticServerSpanEntry['layer'];
    DurationMs: number;
    ErrorMessage: string;
    Attributes: RunTapeValue;
}

/** Sanitized error/warn log entry extracted from client or server logs. */
export interface SanitizedMjdiagLog {
    Timestamp: string;
    Severity: DiagnosticLogEntry['severity'];
    Source: DiagnosticLogEntry['source'];
    Category?: string;
    Message: string;
    TraceId?: string;
    Stack?: string;
    Data: RunTapeValue;
}

/** Sanitized slow or failed SQL entry extracted from `server/sql.ndjson`. */
export interface SanitizedMjdiagSqlIssue {
    Timestamp: string;
    TraceId?: string;
    Sql: string;
    DurationMs: number;
    ErrorMessage?: string;
}

/** Sanitized user reproduction context extracted from `repro.json`. */
export interface SanitizedMjdiagRepro {
    Route?: string;
    UserComment?: string;
    Breadcrumbs: Array<{
        Timestamp: string;
        Type: string;
        Target: string;
        Detail?: string;
    }>;
}

/** Sanitized, strictly validated payload produced by adapting a `.mjdiag` bundle. */
export interface AdaptedMjdiagBundle {
    BundleId: string;
    SchemaVersion: string;
    CreatedAt: string;
    CaptureReason: string;
    /** Lowercase 64-char SHA-256 hex digest of the verified archive bytes or canonical bundle JSON. */
    BundleDigestSha256: string;
    MjVersion: string;
    Findings: SanitizedMjdiagFinding[];
    ErrorTraces: SanitizedMjdiagTraceSpan[];
    ErrorLogs: SanitizedMjdiagLog[];
    SqlIssues: SanitizedMjdiagSqlIssue[];
    Repro: SanitizedMjdiagRepro;
    RedactionProof: EvalProposalRedactionProof;
}

/** Discriminated fail-closed result returned by the `.mjdiag` bundle adapter. */
export type MjdiagAdapterResult =
    | { Success: true; Bundle: AdaptedMjdiagBundle }
    | {
          Success: false;
          ErrorCode: MjdiagAdapterErrorCode;
          Message: string;
          ArchiveReasonCode?: ArchiveVerificationReasonCode;
      };

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const SLOW_SQL_THRESHOLD_MS = 1000; // 1s SQL duration cutoff when selecting non-error SQL anomalies

const VALID_FINDING_SEVERITIES: ReadonlySet<DiagnosticFindingSeverity> = new Set([
    'info',
    'warning',
    'critical',
]);

const VALID_FINDING_CATEGORIES: ReadonlySet<DiagnosticFindingCategory> = new Set([
    'n_plus_one_sql',
    'slow_sql',
    'graphql_error_rate',
    'failed_entity_save',
    'memory_pressure',
    'db_pool_exhaustion',
    'clock_skew',
    'event_loop_stall',
    'websocket_reconnect_storm',
]);

const VALID_SPAN_LAYERS: ReadonlySet<DiagnosticServerSpanEntry['layer']> = new Set([
    'http',
    'auth',
    'graphql',
    'resolver',
    'entity',
    'sql',
    'action',
    'agent',
    'custom',
]);

const VALID_SPAN_STATUSES: ReadonlySet<DiagnosticServerSpanEntry['status']> = new Set([
    'ok',
    'error',
]);

const VALID_LOG_SEVERITIES: ReadonlySet<DiagnosticLogEntry['severity']> = new Set([
    'debug',
    'info',
    'warn',
    'error',
]);

const VALID_LOG_SOURCES: ReadonlySet<DiagnosticLogEntry['source']> = new Set([
    'client',
    'server',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
    return value === undefined || typeof value === 'string';
}

function isValidFindingElement(item: unknown): boolean {
    if (!isPlainObject(item)) {
        return false;
    }
    if (
        typeof item.id !== 'string' ||
        typeof item.severity !== 'string' ||
        !VALID_FINDING_SEVERITIES.has(item.severity as DiagnosticFindingSeverity) ||
        typeof item.category !== 'string' ||
        !VALID_FINDING_CATEGORIES.has(item.category as DiagnosticFindingCategory) ||
        typeof item.title !== 'string' ||
        typeof item.summary !== 'string' ||
        typeof item.recommendation !== 'string'
    ) {
        return false;
    }
    if (item.evidence !== undefined && !isPlainObject(item.evidence)) {
        return false;
    }
    if (
        item.relatedTraceIds !== undefined &&
        (!Array.isArray(item.relatedTraceIds) || !item.relatedTraceIds.every((t) => typeof t === 'string'))
    ) {
        return false;
    }
    return true;
}

function isValidTraceSpanElement(item: unknown): boolean {
    if (!isPlainObject(item)) {
        return false;
    }
    return (
        typeof item.traceId === 'string' &&
        typeof item.spanId === 'string' &&
        isOptionalString(item.parentSpanId) &&
        typeof item.name === 'string' &&
        typeof item.layer === 'string' &&
        VALID_SPAN_LAYERS.has(item.layer as DiagnosticServerSpanEntry['layer']) &&
        typeof item.durationMs === 'number' &&
        Number.isFinite(item.durationMs) &&
        typeof item.status === 'string' &&
        VALID_SPAN_STATUSES.has(item.status as DiagnosticServerSpanEntry['status']) &&
        isOptionalString(item.errorMessage) &&
        (item.attributes === undefined || isPlainObject(item.attributes))
    );
}

function isValidLogElement(item: unknown): boolean {
    if (!isPlainObject(item)) {
        return false;
    }
    return (
        typeof item.timestamp === 'string' &&
        typeof item.severity === 'string' &&
        VALID_LOG_SEVERITIES.has(item.severity as DiagnosticLogEntry['severity']) &&
        typeof item.source === 'string' &&
        VALID_LOG_SOURCES.has(item.source as DiagnosticLogEntry['source']) &&
        isOptionalString(item.category) &&
        typeof item.message === 'string' &&
        isOptionalString(item.traceId) &&
        isOptionalString(item.errorStack) &&
        isOptionalString(item.stack) &&
        (item.data === undefined || isPlainObject(item.data))
    );
}

function isValidSqlElement(item: unknown): boolean {
    if (!isPlainObject(item)) {
        return false;
    }
    return (
        typeof item.timestamp === 'string' &&
        isOptionalString(item.traceId) &&
        typeof item.sql === 'string' &&
        typeof item.durationMs === 'number' &&
        Number.isFinite(item.durationMs) &&
        isOptionalString(item.errorMessage)
    );
}

function isValidBreadcrumbElement(item: unknown): boolean {
    if (!isPlainObject(item)) {
        return false;
    }
    return (
        typeof item.timestamp === 'string' &&
        isOptionalString(item.type) &&
        isOptionalString(item.kind) &&
        typeof item.target === 'string' &&
        isOptionalString(item.detail)
    );
}

function validateArrayElements(
    value: unknown,
    name: string,
    validator: (item: unknown) => boolean
): string | null {
    if (!Array.isArray(value)) {
        return `Expected "${name}" to be an array.`;
    }
    for (let i = 0; i < value.length; i++) {
        if (!validator(value[i])) {
            return `Invalid element at "${name}[${i}]".`;
        }
    }
    return null;
}

function validateBundleDataShape(data: unknown): string | null {
    if (!isPlainObject(data)) {
        return 'DiagnosticBundleData must be a non-null object.';
    }
    if (!isPlainObject(data.environment) || typeof data.environment.mjVersion !== 'string') {
        return 'DiagnosticBundleData.environment.mjVersion must be a string.';
    }
    if (!isPlainObject(data.repro)) {
        return 'DiagnosticBundleData.repro must be an object.';
    }
    return (
        validateArrayElements(data.repro.breadcrumbs, 'repro.breadcrumbs', isValidBreadcrumbElement) ??
        validateArrayElements(data.clientLogs, 'clientLogs', isValidLogElement) ??
        validateArrayElements(data.clientWaterfall, 'clientWaterfall', isPlainObject) ??
        validateArrayElements(data.clientTelemetry, 'clientTelemetry', isPlainObject) ??
        validateArrayElements(data.serverTraces, 'serverTraces', isValidTraceSpanElement) ??
        validateArrayElements(data.serverSql, 'serverSql', isValidSqlElement) ??
        validateArrayElements(data.serverLogs, 'serverLogs', isValidLogElement) ??
        validateArrayElements(data.findings, 'findings', isValidFindingElement)
    );
}

function sha256Hex(input: Uint8Array | string): string {
    return createHash('sha256').update(input).digest('hex');
}

function mapArchiveErrorCode(code: ArchiveVerificationReasonCode | undefined): MjdiagAdapterErrorCode {
    switch (code) {
        case 'ZIP_BOMB_RATIO_EXCEEDED':
            return 'ZIP_BOMB';
        case 'MAX_UNCOMPRESSED_BYTES_EXCEEDED':
        case 'MAX_ENTRY_COUNT_EXCEEDED':
            return 'OVERSIZED_BUNDLE';
        case 'UNSAFE_ENTRY_PATH':
        case 'DISALLOWED_ENTRY_NAME':
        case 'UNLISTED_ENTRY':
            return 'UNSAFE_ENTRY';
        case 'INVALID_MANIFEST_SCHEMA':
            return 'SCHEMA_INVALID';
        default:
            return 'INVALID_ARCHIVE';
    }
}

function containsUnsafeKeysOrExcessDepth(
    value: unknown,
    maxDepth: number,
    depth: number,
    seen: WeakSet<object>
): string | null {
    if (value === null || value === undefined || typeof value !== 'object') {
        return null;
    }
    if (depth > maxDepth) {
        return `Payload nesting depth exceeds maximum (${maxDepth}).`;
    }
    if (seen.has(value)) {
        return 'Payload contains circular object references.';
    }
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            for (const item of value) {
                const err = containsUnsafeKeysOrExcessDepth(item, maxDepth, depth + 1, seen);
                if (err) {
                    return err;
                }
            }
            return null;
        }
        const record = value as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (FORBIDDEN_KEYS.has(key)) {
                return `Untrusted property key "${key}" rejected.`;
            }
            const err = containsUnsafeKeysOrExcessDepth(record[key], maxDepth, depth + 1, seen);
            if (err) {
                return err;
            }
        }
        return null;
    } finally {
        seen.delete(value);
    }
}

function isValidManifestShape(manifest: DiagnosticBundleManifest): boolean {
    return (
        isPlainObject(manifest) &&
        manifest.schemaVersion === '1.0' &&
        typeof manifest.bundleId === 'string' &&
        manifest.bundleId.trim().length > 0 &&
        typeof manifest.createdAt === 'string' &&
        isPlainObject(manifest.files)
    );
}

function scrubStringField(scrubber: PIIScrubber, value: unknown, path: string): string {
    if (typeof value !== 'string') {
        return '';
    }
    return scrubber.ScrubString(value, path);
}

function sanitizeFindings(
    findings: readonly DiagnosticFinding[],
    scrubber: PIIScrubber,
    maxItems: number
): SanitizedMjdiagFinding[] {
    return findings.slice(0, maxItems).map((f, idx) => ({
        Id: scrubStringField(scrubber, f.id, `findings[${idx}].id`),
        Severity: f.severity,
        Category: f.category,
        Title: scrubStringField(scrubber, f.title, `findings[${idx}].title`),
        Summary: scrubStringField(scrubber, f.summary, `findings[${idx}].summary`),
        Recommendation: scrubStringField(scrubber, f.recommendation, `findings[${idx}].recommendation`),
        Evidence: scrubber.ScrubJsonValue(f.evidence ?? {}, `findings[${idx}].evidence`),
        RelatedTraceIds: Array.isArray(f.relatedTraceIds)
            ? f.relatedTraceIds.map((t, tIdx) => scrubStringField(scrubber, t, `findings[${idx}].relatedTraceIds[${tIdx}]`))
            : [],
    }));
}

function sanitizeErrorTraces(
    traces: readonly DiagnosticServerSpanEntry[],
    scrubber: PIIScrubber,
    maxItems: number
): SanitizedMjdiagTraceSpan[] {
    return traces
        .filter((t) => t.status === 'error' || t.layer === 'agent')
        .slice(0, maxItems)
        .map((t, idx) => ({
            TraceId: scrubStringField(scrubber, t.traceId, `traces[${idx}].traceId`),
            SpanId: scrubStringField(scrubber, t.spanId, `traces[${idx}].spanId`),
            ParentSpanId: t.parentSpanId ? scrubStringField(scrubber, t.parentSpanId, `traces[${idx}].parentSpanId`) : undefined,
            Name: scrubStringField(scrubber, t.name, `traces[${idx}].name`),
            Layer: t.layer,
            DurationMs: Number.isFinite(t.durationMs) && t.durationMs >= 0 ? t.durationMs : 0,
            ErrorMessage: scrubStringField(scrubber, t.errorMessage ?? '', `traces[${idx}].errorMessage`),
            Attributes: scrubber.ScrubJsonValue(t.attributes ?? {}, `traces[${idx}].attributes`),
        }));
}

function sanitizeErrorLogs(
    clientLogs: readonly DiagnosticLogEntry[],
    serverLogs: readonly DiagnosticLogEntry[],
    scrubber: PIIScrubber,
    maxItems: number
): SanitizedMjdiagLog[] {
    const combined = [...serverLogs, ...clientLogs].filter(
        (entry) => entry.severity === 'error' || entry.severity === 'warn'
    );
    return combined.slice(0, maxItems).map((entry, idx) => ({
        Timestamp: scrubStringField(scrubber, entry.timestamp, `logs[${idx}].timestamp`),
        Severity: entry.severity,
        Source: entry.source,
        Category: entry.category ? scrubStringField(scrubber, entry.category, `logs[${idx}].category`) : undefined,
        Message: scrubStringField(scrubber, entry.message, `logs[${idx}].message`),
        TraceId: entry.traceId ? scrubStringField(scrubber, entry.traceId, `logs[${idx}].traceId`) : undefined,
        Stack: entry.errorStack || entry.stack
            ? scrubStringField(scrubber, entry.errorStack ?? entry.stack ?? '', `logs[${idx}].stack`)
            : undefined,
        Data: scrubber.ScrubJsonValue(entry.data ?? {}, `logs[${idx}].data`),
    }));
}

function sanitizeSqlIssues(
    sqlEntries: readonly DiagnosticSqlEntry[],
    scrubber: PIIScrubber,
    maxItems: number
): SanitizedMjdiagSqlIssue[] {
    return sqlEntries
        .filter((s) => Boolean(s.errorMessage) || (Number.isFinite(s.durationMs) && s.durationMs >= SLOW_SQL_THRESHOLD_MS))
        .slice(0, maxItems)
        .map((s, idx) => ({
            Timestamp: scrubStringField(scrubber, s.timestamp, `sql[${idx}].timestamp`),
            TraceId: s.traceId ? scrubStringField(scrubber, s.traceId, `sql[${idx}].traceId`) : undefined,
            Sql: scrubStringField(scrubber, s.sql, `sql[${idx}].sql`),
            DurationMs: Number.isFinite(s.durationMs) && s.durationMs >= 0 ? s.durationMs : 0,
            ErrorMessage: s.errorMessage ? scrubStringField(scrubber, s.errorMessage, `sql[${idx}].errorMessage`) : undefined,
        }));
}

function sanitizeRepro(
    repro: DiagnosticBundleData['repro'],
    scrubber: PIIScrubber,
    maxItems: number
): SanitizedMjdiagRepro {
    const breadcrumbs: DiagnosticBreadcrumb[] = Array.isArray(repro.breadcrumbs)
        ? repro.breadcrumbs.slice(0, maxItems)
        : [];
    return {
        Route: repro.route ? scrubStringField(scrubber, repro.route, 'repro.route') : undefined,
        UserComment: repro.userComment || repro.userNotes
            ? scrubStringField(scrubber, repro.userComment ?? repro.userNotes ?? '', 'repro.userComment')
            : undefined,
        Breadcrumbs: breadcrumbs.map((b, idx) => ({
            Timestamp: scrubStringField(scrubber, b.timestamp, `repro.breadcrumbs[${idx}].timestamp`),
            Type: scrubStringField(scrubber, b.type ?? b.kind ?? 'unknown', `repro.breadcrumbs[${idx}].type`),
            Target: scrubStringField(scrubber, b.target, `repro.breadcrumbs[${idx}].target`),
            Detail: b.detail ? scrubStringField(scrubber, b.detail, `repro.breadcrumbs[${idx}].detail`) : undefined,
        })),
    };
}

function verifySanitizedBundleClean(scrubber: PIIScrubber, bundle: Omit<AdaptedMjdiagBundle, 'RedactionProof'>): boolean {
    const findingsClean = bundle.Findings.every(
        (f) =>
            scrubber.VerifyClean(f.Id) &&
            scrubber.VerifyClean(f.Severity) &&
            scrubber.VerifyClean(f.Category) &&
            scrubber.VerifyClean(f.Title) &&
            scrubber.VerifyClean(f.Summary) &&
            scrubber.VerifyClean(f.Recommendation) &&
            scrubber.VerifyClean(f.Evidence) &&
            f.RelatedTraceIds.every((id) => scrubber.VerifyClean(id))
    );
    const tracesClean = bundle.ErrorTraces.every(
        (t) =>
            scrubber.VerifyClean(t.Name) &&
            scrubber.VerifyClean(t.ErrorMessage) &&
            scrubber.VerifyClean(t.Attributes)
    );
    const logsClean = bundle.ErrorLogs.every(
        (l) =>
            scrubber.VerifyClean(l.Message) &&
            scrubber.VerifyClean(l.Stack ?? null) &&
            scrubber.VerifyClean(l.Data)
    );
    const sqlClean = bundle.SqlIssues.every(
        (s) => scrubber.VerifyClean(s.Sql) && scrubber.VerifyClean(s.ErrorMessage ?? null)
    );
    const reproClean =
        scrubber.VerifyClean(bundle.Repro.Route ?? null) &&
        scrubber.VerifyClean(bundle.Repro.UserComment ?? null) &&
        bundle.Repro.Breadcrumbs.every(
            (b) => scrubber.VerifyClean(b.Target) && scrubber.VerifyClean(b.Detail ?? null)
        );
    return findingsClean && tracesClean && logsClean && sqlClean && reproClean;
}

/**
 * Strictly validates, parses, and PII-scrubs raw `.mjdiag` ZIP archive bytes using
 * `@memberjunction/diagnostics` (`VerifyBundleArchive` + `ParseBundleDataFromArchive`)
 * and A-S1's `PIIScrubber`. Fails closed on any malformed, oversized, zip-bomb, unsafe,
 * untrusted, or unclean payload.
 */
export async function AdaptMjdiagArchive(
    archiveBytes: Uint8Array,
    options?: MjdiagAdapterOptions
): Promise<MjdiagAdapterResult> {
    if (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength === 0) {
        return {
            Success: false,
            ErrorCode: 'INVALID_ARCHIVE',
            Message: 'Archive payload must be a non-empty Uint8Array.',
        };
    }

    const limits: VerifyBundleArchiveOptions = {
        maxCompressedBytes: options?.ArchiveLimits?.maxCompressedBytes ?? DEFAULT_MJDIAG_MAX_COMPRESSED_BYTES,
        maxUncompressedBytes: options?.ArchiveLimits?.maxUncompressedBytes ?? DEFAULT_MJDIAG_MAX_UNCOMPRESSED_BYTES,
        maxCompressionRatio: options?.ArchiveLimits?.maxCompressionRatio ?? DEFAULT_MJDIAG_MAX_COMPRESSION_RATIO,
        maxEntries: options?.ArchiveLimits?.maxEntries ?? DEFAULT_MJDIAG_MAX_ENTRIES,
    };

    if (archiveBytes.byteLength > (limits.maxCompressedBytes ?? DEFAULT_MJDIAG_MAX_COMPRESSED_BYTES)) {
        return {
            Success: false,
            ErrorCode: 'OVERSIZED_BUNDLE',
            Message: `Archive size (${archiveBytes.byteLength} bytes) exceeds limit (${limits.maxCompressedBytes} bytes).`,
            ArchiveReasonCode: 'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
        };
    }

    let verification: BundleArchiveVerificationResult;
    try {
        verification = await VerifyBundleArchive(archiveBytes, limits);
    } catch (err) {
        return {
            Success: false,
            ErrorCode: 'INVALID_ARCHIVE',
            Message: `Failed to verify .mjdiag archive: ${err instanceof Error ? err.message : String(err)}`,
        };
    }

    if (!verification.valid || !verification.manifest || !verification.entries) {
        return {
            Success: false,
            ErrorCode: mapArchiveErrorCode(verification.reasonCode),
            Message: verification.reason ?? 'Archive verification failed.',
            ArchiveReasonCode: verification.reasonCode,
        };
    }

    let parsedData: DiagnosticBundleData;
    try {
        parsedData = ParseBundleDataFromArchive(verification);
    } catch (err) {
        return {
            Success: false,
            ErrorCode: 'SCHEMA_INVALID',
            Message: `Failed to parse .mjdiag bundle entries: ${err instanceof Error ? err.message : String(err)}`,
        };
    }

    return AdaptMjdiagBundleData(parsedData, verification.manifest, options, sha256Hex(archiveBytes));
}

/**
 * Validates and PII-scrubs an already-parsed {@link DiagnosticBundleData} payload against
 * schema, prototype-pollution, depth, and post-scrub verification invariants.
 */
export function AdaptMjdiagBundleData(
    data: DiagnosticBundleData,
    manifest?: DiagnosticBundleManifest,
    options?: MjdiagAdapterOptions,
    precomputedDigestHex?: string
): MjdiagAdapterResult {
    const maxDepth = options?.MaxJsonDepth ?? DEFAULT_MJDIAG_MAX_JSON_DEPTH;
    const maxItems = options?.MaxExtractedItems ?? DEFAULT_MJDIAG_MAX_EXTRACTED_ITEMS;

    const shapeError = validateBundleDataShape(data);
    if (shapeError) {
        return {
            Success: false,
            ErrorCode: 'SCHEMA_INVALID',
            Message: `DiagnosticBundleData failed structural schema validation: ${shapeError}`,
        };
    }

    if (manifest && !isValidManifestShape(manifest)) {
        return {
            Success: false,
            ErrorCode: 'SCHEMA_INVALID',
            Message: 'DiagnosticBundleManifest failed schema validation.',
        };
    }

    const unsafeReason = containsUnsafeKeysOrExcessDepth(data, maxDepth, 0, new WeakSet<object>());
    if (unsafeReason) {
        return {
            Success: false,
            ErrorCode: 'UNTRUSTED_PAYLOAD',
            Message: unsafeReason,
        };
    }

    if (manifest) {
        const unsafeManifestReason = containsUnsafeKeysOrExcessDepth(manifest, maxDepth, 0, new WeakSet<object>());
        if (unsafeManifestReason) {
            return {
                Success: false,
                ErrorCode: 'UNTRUSTED_PAYLOAD',
                Message: unsafeManifestReason,
            };
        }
    }

    const profile = options?.RedactionProfile ?? CreateDefaultRedactionProfile();
    const scrubber = new PIIScrubber(profile, maxDepth);

    // Scrub contrib payloads as well so any secrets embedded there are counted and verified
    let contribClean = true;
    if (data.contrib) {
        const scrubbedContrib = scrubber.ScrubJsonValue(data.contrib, 'contrib');
        contribClean = scrubber.VerifyClean(scrubbedContrib);
    }

    const draftWithoutProof: Omit<AdaptedMjdiagBundle, 'RedactionProof'> = {
        BundleId: scrubStringField(scrubber, manifest?.bundleId ?? 'inline-mjdiag', 'manifest.bundleId'),
        SchemaVersion: manifest?.schemaVersion ?? '1.0',
        CreatedAt: scrubStringField(scrubber, manifest?.createdAt ?? new Date().toISOString(), 'manifest.createdAt'),
        CaptureReason: scrubStringField(scrubber, manifest?.captureReason ?? 'EvalArchitectImport', 'manifest.captureReason'),
        BundleDigestSha256: precomputedDigestHex ?? sha256Hex(JSON.stringify({ manifest: manifest ?? null, data })),
        MjVersion: scrubStringField(scrubber, data.environment.mjVersion, 'environment.mjVersion'),
        Findings: sanitizeFindings(data.findings, scrubber, maxItems),
        ErrorTraces: sanitizeErrorTraces(data.serverTraces, scrubber, maxItems),
        ErrorLogs: sanitizeErrorLogs(data.clientLogs, data.serverLogs, scrubber, maxItems),
        SqlIssues: sanitizeSqlIssues(data.serverSql, scrubber, maxItems),
        Repro: sanitizeRepro(data.repro, scrubber, maxItems),
    };

    const verifiedClean = contribClean && verifySanitizedBundleClean(scrubber, draftWithoutProof);
    if (!verifiedClean) {
        return {
            Success: false,
            ErrorCode: 'REDACTION_FAILED',
            Message: 'Adapted .mjdiag payload failed post-scrub PII verification and was rejected fail-closed.',
        };
    }

    const hits = scrubber.GetHits();
    const redactionProof: EvalProposalRedactionProof = {
        ProfileId: scrubber.ProfileId,
        RedactedCount: hits.Total,
        VerifiedClean: true,
        RedactedPaths: scrubber.GetRedactedPaths(),
    };

    return {
        Success: true,
        Bundle: {
            ...draftWithoutProof,
            RedactionProof: redactionProof,
        },
    };
}
