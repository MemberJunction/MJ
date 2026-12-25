/**
 * Two-pass cycle-safe structured JSON/object payload scrubber (`ScrubStructuredPayload`).
 *
 * Pass 1 traverses the object graph safely (`WeakSet<object>` + active ancestor stack),
 * derives context words from camelCase/snake_case property names, honors glob `AllowPaths`,
 * unconditional `ForceRedactPaths`, `SkipUUIDValues`, and `MaxDepth`.
 *
 * Pass 2 executes a SINGLE batched `DetectBatch()` call across all collected leaf strings
 * (amortizing Stage-2 calls) and returns an immutable scrubbed clone with telemetry.
 */

import { IsExactUUID } from '../normalizer/ImmunityMask.js';
import type {
    PIIDetectOptions,
    PIIDetectResult,
    PIIEntityType,
    PIIOperatorConfig,
    PIISpan,
    StructuredScrubOptions,
    StructuredScrubResult,
} from '../types.js';
import type { PIIRedactionOperatorRegistry } from '../vault/PIIRedactionOperatorRegistry.js';
import { PIIVault } from '../vault/PIIVault.js';

/** Default maximum object recursion depth during structured payload scrubbing. */
export const DEFAULT_MAX_STRUCTURED_DEPTH = 24; // Bounds recursive object traversal against deeply nested payloads

const MIN_SCANNABLE_NUMERIC_LEAF = 1_000_000; // Minimum 7-digit integer threshold for numeric PII IDs (SSN/CC/NPI/ABA/DL/MRN)
const MIN_SCANNABLE_BIGINT_LEAF = 1_000_000n; // BigInt equivalent of 7-digit minimum numeric PII ID threshold
const FORCED_REDACTION_ENTITY_TYPE: PIIEntityType = 'CUSTOM:FORCED_REDACTION';

/** Batched detection callback invoked once per `ScrubStructuredPayload` execution. */
export type StructuredDetectBatchFn = (
    texts: readonly string[],
    options: readonly PIIDetectOptions[]
) => Promise<PIIDetectResult[]>;

interface CollectedLeaf {
    /** Mathematically injective segment-path key preventing dotted-key collisions (e.g. `{'a.b'}` vs `{a:{b}}`). */
    CanonicalKey: string;
    /** Human-readable dotted path used for glob matching and `TouchedPaths` reporting. */
    Path: string;
    FieldName: string;
    Value: string;
    DerivedContextWords: string[];
}

/**
 * Splits a camelCase, PascalCase, snake_case, or kebab-case property name into lowercase context words.
 * Example: `patientSocialSecurityNo` -> `['patient', 'social', 'security', 'no']`.
 */
export function SplitIdentifierToContextWords(fieldName: string): string[] {
    if (!fieldName) {
        return [];
    }
    const spaced = fieldName
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[^A-Za-z0-9]+/g, ' ')
        .trim()
        .toLowerCase();
    return spaced.length > 0 ? spaced.split(/\s+/) : [];
}

/** Normalizes concrete array indices (`items[0]`) to generic `items[]` for glob matching. */
function normalizeArrayIndices(path: string): string {
    return path.replace(/\[\d+\]/g, '[]');
}

/** Matches a single dot-delimited path segment against a segment pattern containing optional `*` wildcards. */
function matchSegment(segment: string, pattern: string): boolean {
    if (pattern === '*') {
        return true;
    }
    if (!pattern.includes('*')) {
        return segment === pattern;
    }
    const parts = pattern.split('*');
    let cursor = 0;
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.length === 0) {
            continue;
        }
        const idx = segment.indexOf(part, cursor);
        if (idx < 0) {
            return false;
        }
        if (i === 0 && idx !== 0) {
            return false;
        }
        cursor = idx + part.length;
    }
    const lastPart = parts[parts.length - 1];
    return lastPart.length === 0 || segment.endsWith(lastPart);
}

/** Recursive segment matcher supporting `*` (single segment) and `**` (zero or more segments). */
function matchSegments(pathSegs: readonly string[], patSegs: readonly string[], pi: number, qi: number): boolean {
    if (qi === patSegs.length) {
        return pi === pathSegs.length;
    }
    if (patSegs[qi] === '**') {
        if (matchSegments(pathSegs, patSegs, pi, qi + 1)) {
            return true;
        }
        return pi < pathSegs.length && matchSegments(pathSegs, patSegs, pi + 1, qi);
    }
    if (pi === pathSegs.length) {
        return false;
    }
    if (matchSegment(pathSegs[pi], patSegs[qi])) {
        return matchSegments(pathSegs, patSegs, pi + 1, qi + 1);
    }
    return false;
}

/**
 * Evaluates whether a concrete object path (e.g. `items[0].id` or `metadata.traceId`)
 * matches a dot/wildcard glob pattern (e.g. `items[].id`, `*.ID`, `metadata.*`, `**.secret`).
 */
export function MatchesPathGlob(path: string, pattern: string): boolean {
    if (!path || !pattern) {
        return false;
    }
    const normPath = normalizeArrayIndices(path);
    const normPattern = normalizeArrayIndices(pattern);
    if (normPath === normPattern) {
        return true;
    }
    const pathSegs = normPath.split('.');
    const patSegs = normPattern.split('.');
    return matchSegments(pathSegs, patSegs, 0, 0);
}

function matchesAnyGlob(path: string, patterns?: readonly string[]): boolean {
    if (!patterns || patterns.length === 0) {
        return false;
    }
    for (const pattern of patterns) {
        if (MatchesPathGlob(path, pattern)) {
            return true;
        }
    }
    return false;
}

/** Builds a child display path string for an object property. */
function joinObjectPath(parentPath: string, key: string): string {
    return parentPath.length > 0 ? `${parentPath}.${key}` : key;
}

/** Builds a child display path string for an array element. */
function joinArrayPath(parentPath: string, index: number): string {
    return parentPath.length > 0 ? `${parentPath}[${index}]` : `[${index}]`;
}

/** Appends a length-prefixed object key segment for unambiguous identity across keys containing dots or brackets. */
function appendObjectCanonicalKey(parentKey: string, key: string): string {
    const seg = `K:${key.length}:${key}`;
    return parentKey.length > 0 ? `${parentKey}|${seg}` : seg;
}

/** Appends an array index segment for unambiguous identity. */
function appendArrayCanonicalKey(parentKey: string, index: number): string {
    const seg = `I:${index}`;
    return parentKey.length > 0 ? `${parentKey}|${seg}` : seg;
}

/** Defines an own enumerable/writable/configurable data property without triggering `Object.prototype.__proto__` setters. */
function defineSafeDataProperty(target: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    });
}

/** Formats a `Date` to ISO-8601 when valid, or falls back to `String(date)` (`'Invalid Date'`) when `NaN`. */
function formatDateForForcedSerialization(date: Date): string {
    return Number.isNaN(date.getTime()) ? String(date) : date.toISOString();
}

/** Converts any non-null JS value (including numbers, bigints, dates, and cyclic subtrees) into a safe string for forced redaction. */
function serializeForcedValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return String(value);
    }
    if (value instanceof Date) {
        return formatDateForForcedSerialization(value);
    }
    if (value instanceof RegExp) {
        return value.toString();
    }
    if (typeof value === 'object' && value !== null) {
        const ancestors = new WeakSet<object>();
        const sanitizeForJson = (node: unknown): unknown => {
            if (node === null || node === undefined) {
                return node;
            }
            if (typeof node === 'bigint') {
                return String(node);
            }
            if (node instanceof Date) {
                return formatDateForForcedSerialization(node);
            }
            if (node instanceof RegExp) {
                return node.toString();
            }
            if (typeof node !== 'object') {
                return node;
            }
            if (ancestors.has(node)) {
                return '[Circular]';
            }
            ancestors.add(node);
            let out: unknown;
            if (Array.isArray(node)) {
                out = node.map((item) => sanitizeForJson(item));
            } else {
                const rec: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
                    defineSafeDataProperty(rec, k, sanitizeForJson(v));
                }
                out = rec;
            }
            ancestors.delete(node);
            return out;
        };
        return JSON.stringify(sanitizeForJson(value));
    }
    return String(value);
}

/** Cycle-safe reservation pass marking all existing `[[PII:...]]` placeholders across the entire input graph. */
function reserveTokensInStructuredValue(
    value: unknown,
    depth: number,
    maxDepth: number,
    ancestors: WeakSet<object>,
    vault: PIIVault
): void {
    if (value === null || value === undefined || depth > maxDepth) {
        return;
    }
    if (typeof value === 'string') {
        vault.ReserveTokens(value);
        return;
    }
    if (typeof value !== 'object' || value instanceof Date || value instanceof RegExp) {
        return;
    }
    if (ancestors.has(value)) {
        return;
    }
    ancestors.add(value);
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            reserveTokensInStructuredValue(value[i], depth + 1, maxDepth, ancestors, vault);
        }
    } else {
        for (const propVal of Object.values(value as Record<string, unknown>)) {
            reserveTokensInStructuredValue(propVal, depth + 1, maxDepth, ancestors, vault);
        }
    }
    ancestors.delete(value);
}

interface StructuredVaultState {
    Vault?: PIIVault;
    TokensReserved: boolean;
    RootData: unknown;
    MaxDepth: number;
}

/**
 * Immutably clones a value matched by `AllowPaths` without normal PII detection while still
 * honoring unconditional `ForceRedactPaths` on any nested descendant, plus cycle and depth safety.
 */
function cloneUntouchedValue(
    value: unknown,
    currentPath: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): unknown {
    if (value === null || value === undefined) {
        return value;
    }
    if (currentPath.length > 0 && matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths)) {
        return applyForcedRedaction(value, currentPath, ctx);
    }
    if (typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof RegExp) {
        return new RegExp(value.source, value.flags);
    }
    if (ancestors.has(value)) {
        return '[Circular]';
    }
    if (depth >= ctx.MaxDepth) {
        return '[MaxDepthExceeded]';
    }
    ancestors.add(value);
    let cloned: unknown;
    if (Array.isArray(value)) {
        cloned = value.map((item, idx) =>
            cloneUntouchedValue(item, joinArrayPath(currentPath, idx), depth + 1, ancestors, ctx)
        );
    } else {
        const outObj: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            defineSafeDataProperty(
                outObj,
                key,
                cloneUntouchedValue(propVal, joinObjectPath(currentPath, key), depth + 1, ancestors, ctx)
            );
        }
        cloned = outObj;
    }
    ancestors.delete(value);
    return cloned;
}

/** Resolves operator config for an entity type, ensuring a `PIIVault` with reserved input tokens when reversible. */
function resolveOperatorAndVault(
    entityType: PIIEntityType,
    options: StructuredScrubOptions,
    registry: PIIRedactionOperatorRegistry,
    vaultState: StructuredVaultState
): { Operator: ReturnType<PIIRedactionOperatorRegistry['Resolve']>; Config: PIIOperatorConfig } {
    const defaultConfig: PIIOperatorConfig = {
        Type: options.Mode ?? 'redact',
        ...options.OperatorConfig,
    };
    const config = options.EntityOperators?.[entityType] ?? defaultConfig;
    const operator = registry.Resolve(config.Type);
    if (operator.IsReversible) {
        if (!vaultState.Vault) {
            vaultState.Vault =
                options.Vault ??
                new PIIVault({
                    OwnerUserID: options.VaultOwnerUserID,
                    ConversationID: options.VaultConversationID,
                    TTLMs: options.VaultTTLMs,
                });
        }
        if (!vaultState.TokensReserved) {
            vaultState.TokensReserved = true;
            reserveTokensInStructuredValue(
                vaultState.RootData,
                0,
                vaultState.MaxDepth,
                new WeakSet<object>(),
                vaultState.Vault
            );
        }
    }
    return { Operator: operator, Config: config };
}

/** Applies operator transformations to non-overlapping spans in a single leaf string. */
function applySpansToLeaf(
    text: string,
    spans: readonly PIISpan[],
    options: StructuredScrubOptions,
    registry: PIIRedactionOperatorRegistry,
    vaultState: StructuredVaultState,
    entityCounts: Partial<Record<PIIEntityType, number>>
): { Scrubbed: string; Count: number } {
    if (spans.length === 0) {
        return { Scrubbed: text, Count: 0 };
    }
    let out = '';
    let cursor = 0;
    for (const span of spans) {
        if (span.Start < cursor || span.End > text.length) {
            continue;
        }
        const originalValue = text.slice(span.Start, span.End);
        const { Operator, Config } = resolveOperatorAndVault(span.EntityType, options, registry, vaultState);
        const replacement = Operator.Apply({
            OriginalValue: originalValue,
            EntityType: span.EntityType,
            Span: span,
            Config: Config,
            Vault: vaultState.Vault,
        });
        out += text.slice(cursor, span.Start) + replacement;
        cursor = span.End;
        entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
    }
    out += text.slice(cursor);
    return { Scrubbed: out, Count: spans.length };
}

/** Converts an eligible integer `number` or `bigint` leaf to its decimal string representation for scanning. */
function extractScannableNumericString(value: unknown, scanNumericLeaves: boolean): string | null {
    if (!scanNumericLeaves) {
        return null;
    }
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_SCANNABLE_NUMERIC_LEAF) {
        return String(value);
    }
    if (typeof value === 'bigint' && value >= MIN_SCANNABLE_BIGINT_LEAF) {
        return value.toString();
    }
    return null;
}

/** Pass 1: collects eligible string and integer numeric leaves while tracking cycles via `WeakSet<object>`. */
function collectLeaves(
    value: unknown,
    canonicalKey: string,
    currentPath: string,
    fieldName: string,
    depth: number,
    maxDepth: number,
    options: StructuredScrubOptions,
    ancestors: WeakSet<object>,
    leaves: CollectedLeaf[]
): void {
    if (value === null || value === undefined || depth > maxDepth) {
        return;
    }
    if (currentPath.length > 0) {
        // Evaluate unconditional ForceRedactPaths BEFORE AllowPaths
        if (matchesAnyGlob(currentPath, options.ForceRedactPaths)) {
            return; // Unconditionally redacted in Pass 2 (skip whole leaf or subtree in Pass 1)
        }
        if (matchesAnyGlob(currentPath, options.AllowPaths)) {
            return; // Normal leaves inside allowed subtrees are skipped; forced descendants run in Pass 2
        }
    }
    if (typeof value === 'string') {
        if (value.length === 0) {
            return;
        }
        if ((options.SkipUUIDValues ?? true) && IsExactUUID(value)) {
            return;
        }
        const derivedWords =
            (options.UseFieldNameContextHints ?? true) ? SplitIdentifierToContextWords(fieldName) : [];
        leaves.push({
            CanonicalKey: canonicalKey,
            Path: currentPath,
            FieldName: fieldName,
            Value: value,
            DerivedContextWords: derivedWords,
        });
        return;
    }
    const numericString = extractScannableNumericString(value, options.ScanNumericLeaves ?? true);
    if (numericString !== null) {
        const derivedWords =
            (options.UseFieldNameContextHints ?? true) ? SplitIdentifierToContextWords(fieldName) : [];
        leaves.push({
            CanonicalKey: canonicalKey,
            Path: currentPath,
            FieldName: fieldName,
            Value: numericString,
            DerivedContextWords: derivedWords,
        });
        return;
    }
    if (typeof value !== 'object' || value instanceof Date || value instanceof RegExp) {
        return;
    }
    if (ancestors.has(value)) {
        return;
    }
    ancestors.add(value);
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            collectLeaves(
                value[i],
                appendArrayCanonicalKey(canonicalKey, i),
                joinArrayPath(currentPath, i),
                fieldName,
                depth + 1,
                maxDepth,
                options,
                ancestors,
                leaves
            );
        }
    } else {
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            collectLeaves(
                propVal,
                appendObjectCanonicalKey(canonicalKey, key),
                joinObjectPath(currentPath, key),
                key,
                depth + 1,
                maxDepth,
                options,
                ancestors,
                leaves
            );
        }
    }
    ancestors.delete(value);
}

interface RebuildContext {
    MaxDepth: number;
    Options: StructuredScrubOptions;
    Registry: PIIRedactionOperatorRegistry;
    VaultState: StructuredVaultState;
    ScrubbedByKey: Map<string, string>;
    TouchedPaths: Set<string>;
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    RedactionCount: number;
}

/** Applies unconditional forced redaction to any non-null value (primitive, Date, RegExp, or subtree). */
function applyForcedRedaction(value: unknown, currentPath: string, ctx: RebuildContext): string {
    const { Operator, Config } = resolveOperatorAndVault(
        FORCED_REDACTION_ENTITY_TYPE,
        ctx.Options,
        ctx.Registry,
        ctx.VaultState
    );
    // Preserve idempotency when re-scrubbing a reversible token already owned by the active vault.
    if (
        typeof value === 'string' &&
        Operator.IsReversible &&
        ctx.VaultState.Vault &&
        ctx.VaultState.Vault.ResolveToken(value) !== undefined
    ) {
        return value;
    }
    const serialized = serializeForcedValue(value);
    const forcedSpan: PIISpan = {
        Start: 0,
        End: serialized.length,
        EntityType: FORCED_REDACTION_ENTITY_TYPE,
        Score: 1,
        Priority: 100,
    };
    ctx.RedactionCount++;
    ctx.TouchedPaths.add(currentPath);
    ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] =
        (ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] ?? 0) + 1;
    return Operator.Apply({
        OriginalValue: serialized,
        EntityType: FORCED_REDACTION_ENTITY_TYPE,
        Span: forcedSpan,
        Config: Config,
        Vault: ctx.VaultState.Vault,
    });
}

/** Pass 2: builds an immutable scrubbed clone of `value` with cycle and depth guards. */
function rebuildClonedValue(
    value: unknown,
    canonicalKey: string,
    currentPath: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): unknown {
    if (value === null || value === undefined) {
        return value;
    }
    if (currentPath.length > 0) {
        // Unconditional ForceRedactPaths MUST take precedence over AllowPaths
        if (matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths)) {
            return applyForcedRedaction(value, currentPath, ctx);
        }
        if (matchesAnyGlob(currentPath, ctx.Options.AllowPaths)) {
            return cloneUntouchedValue(value, currentPath, depth, ancestors, ctx);
        }
    }
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
        const replacement = ctx.ScrubbedByKey.get(canonicalKey);
        return replacement !== undefined ? replacement : value;
    }
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof RegExp) {
        return new RegExp(value.source, value.flags);
    }
    if (typeof value !== 'object') {
        return value;
    }
    if (ancestors.has(value)) {
        return '[Circular]';
    }
    if (depth >= ctx.MaxDepth) {
        return '[MaxDepthExceeded]';
    }

    ancestors.add(value);
    let cloned: unknown;
    if (Array.isArray(value)) {
        cloned = value.map((item, idx) =>
            rebuildClonedValue(
                item,
                appendArrayCanonicalKey(canonicalKey, idx),
                joinArrayPath(currentPath, idx),
                depth + 1,
                ancestors,
                ctx
            )
        );
    } else {
        const outObj: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            defineSafeDataProperty(
                outObj,
                key,
                rebuildClonedValue(
                    propVal,
                    appendObjectCanonicalKey(canonicalKey, key),
                    joinObjectPath(currentPath, key),
                    depth + 1,
                    ancestors,
                    ctx
                )
            );
        }
        cloned = outObj;
    }
    ancestors.delete(value);
    return cloned;
}

/**
 * Recursively scrubs PII from an arbitrary JSON/object graph in two passes using a single
 * batched `detectBatchFn` invocation and returns an immutable scrubbed clone.
 */
export async function ScrubStructuredPayload<T>(
    data: T,
    detectBatchFn: StructuredDetectBatchFn,
    registry: PIIRedactionOperatorRegistry,
    options: StructuredScrubOptions = {}
): Promise<StructuredScrubResult<T>> {
    const maxDepth = options.MaxDepth ?? DEFAULT_MAX_STRUCTURED_DEPTH;
    const leaves: CollectedLeaf[] = [];
    collectLeaves(data, '', '', '', 0, maxDepth, options, new WeakSet<object>(), leaves);

    const vaultState: StructuredVaultState = {
        Vault: options.Vault,
        TokensReserved: false,
        RootData: data,
        MaxDepth: maxDepth,
    };
    const entityCounts: Partial<Record<PIIEntityType, number>> = {};
    const touchedPaths = new Set<string>();
    const scrubbedByKey = new Map<string, string>();
    let redactionCount = 0;
    let stage2Used = false;
    let stage2Degraded = false;

    if (leaves.length > 0) {
        const baseContextWords = options.ContextWords ?? [];
        const batchOptions: PIIDetectOptions[] = leaves.map((leaf) => ({
            ...options,
            FieldHint: leaf.FieldName || undefined,
            ContextWords:
                leaf.DerivedContextWords.length > 0
                    ? [...baseContextWords, ...leaf.DerivedContextWords]
                    : baseContextWords,
        }));
        const results = await detectBatchFn(
            leaves.map((l) => l.Value),
            batchOptions
        );

        for (let i = 0; i < leaves.length; i++) {
            const leaf = leaves[i];
            const res = results[i];
            if (res.Stage2Used) {
                stage2Used = true;
            }
            if (res.Stage2Degraded) {
                stage2Degraded = true;
            }
            if (res.Spans.length > 0) {
                const applied = applySpansToLeaf(leaf.Value, res.Spans, options, registry, vaultState, entityCounts);
                scrubbedByKey.set(leaf.CanonicalKey, applied.Scrubbed);
                redactionCount += applied.Count;
                touchedPaths.add(leaf.Path);
            }
        }
    }

    const rebuildCtx: RebuildContext = {
        MaxDepth: maxDepth,
        Options: options,
        Registry: registry,
        VaultState: vaultState,
        ScrubbedByKey: scrubbedByKey,
        TouchedPaths: touchedPaths,
        EntityCounts: entityCounts,
        RedactionCount: redactionCount,
    };
    const scrubbedData = rebuildClonedValue(data, '', '', 0, new WeakSet<object>(), rebuildCtx) as T;

    return {
        ScrubbedData: scrubbedData,
        RedactionCount: rebuildCtx.RedactionCount,
        TouchedPaths: Array.from(rebuildCtx.TouchedPaths),
        EntityCounts: rebuildCtx.EntityCounts,
        Vault: vaultState.Vault,
        Stage2Used: stage2Used,
        Stage2Degraded: stage2Degraded,
    };
}
