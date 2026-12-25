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

const FORCED_REDACTION_ENTITY_TYPE: PIIEntityType = 'CUSTOM:FORCED_REDACTION';

/** Batched detection callback invoked once per `ScrubStructuredPayload` execution. */
export type StructuredDetectBatchFn = (
    texts: readonly string[],
    options: readonly PIIDetectOptions[]
) => Promise<PIIDetectResult[]>;

interface CollectedLeaf {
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

/** Builds a child path string for an object property. */
function joinObjectPath(parentPath: string, key: string): string {
    return parentPath.length > 0 ? `${parentPath}.${key}` : key;
}

/** Builds a child path string for an array element. */
function joinArrayPath(parentPath: string, index: number): string {
    return parentPath.length > 0 ? `${parentPath}[${index}]` : `[${index}]`;
}

/** Resolves operator config for an entity type and ensures a `PIIVault` when reversible. */
function resolveOperatorAndVault(
    entityType: PIIEntityType,
    options: StructuredScrubOptions,
    registry: PIIRedactionOperatorRegistry,
    vaultRef: { Vault?: PIIVault }
): { Operator: ReturnType<PIIRedactionOperatorRegistry['Resolve']>; Config: PIIOperatorConfig } {
    const defaultConfig: PIIOperatorConfig = {
        Type: options.Mode ?? 'redact',
        ...options.OperatorConfig,
    };
    const config = options.EntityOperators?.[entityType] ?? defaultConfig;
    const operator = registry.Resolve(config.Type);
    if (operator.IsReversible && !vaultRef.Vault) {
        vaultRef.Vault =
            options.Vault ??
            new PIIVault({
                OwnerUserID: options.VaultOwnerUserID,
                ConversationID: options.VaultConversationID,
                TTLMs: options.VaultTTLMs,
            });
    }
    return { Operator: operator, Config: config };
}

/** Applies operator transformations to non-overlapping spans in a single leaf string. */
function applySpansToLeaf(
    text: string,
    spans: readonly PIISpan[],
    options: StructuredScrubOptions,
    registry: PIIRedactionOperatorRegistry,
    vaultRef: { Vault?: PIIVault },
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
        const { Operator, Config } = resolveOperatorAndVault(span.EntityType, options, registry, vaultRef);
        const replacement = Operator.Apply({
            OriginalValue: originalValue,
            EntityType: span.EntityType,
            Span: span,
            Config: Config,
            Vault: vaultRef.Vault,
        });
        out += text.slice(cursor, span.Start) + replacement;
        cursor = span.End;
        entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
    }
    out += text.slice(cursor);
    return { Scrubbed: out, Count: spans.length };
}

/** Pass 1: collects eligible leaf strings while tracking cycles via `WeakSet<object>`. */
function collectLeaves(
    value: unknown,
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
    if (typeof value === 'string') {
        if (value.length === 0) {
            return;
        }
        if (matchesAnyGlob(currentPath, options.AllowPaths)) {
            return;
        }
        if (matchesAnyGlob(currentPath, options.ForceRedactPaths)) {
            return; // Handled unconditionally in Pass 2 clone without detection
        }
        if ((options.SkipUUIDValues ?? true) && IsExactUUID(value)) {
            return;
        }
        const derivedWords =
            (options.UseFieldNameContextHints ?? true) ? SplitIdentifierToContextWords(fieldName) : [];
        leaves.push({
            Path: currentPath,
            FieldName: fieldName,
            Value: value,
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
    VaultRef: { Vault?: PIIVault };
    ScrubbedByPath: Map<string, string>;
    TouchedPaths: Set<string>;
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    RedactionCount: number;
}

/** Pass 2: builds an immutable scrubbed clone of `value` with cycle and depth guards. */
function rebuildClonedValue(
    value: unknown,
    currentPath: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): unknown {
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'string') {
        if (matchesAnyGlob(currentPath, ctx.Options.AllowPaths)) {
            return value;
        }
        if (matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths) && value.length > 0) {
            const forcedSpan: PIISpan = {
                Start: 0,
                End: value.length,
                EntityType: FORCED_REDACTION_ENTITY_TYPE,
                Score: 1,
                Priority: 100,
            };
            const { Operator, Config } = resolveOperatorAndVault(
                FORCED_REDACTION_ENTITY_TYPE,
                ctx.Options,
                ctx.Registry,
                ctx.VaultRef
            );
            ctx.RedactionCount++;
            ctx.TouchedPaths.add(currentPath);
            ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] =
                (ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] ?? 0) + 1;
            return Operator.Apply({
                OriginalValue: value,
                EntityType: FORCED_REDACTION_ENTITY_TYPE,
                Span: forcedSpan,
                Config: Config,
                Vault: ctx.VaultRef.Vault,
            });
        }
        const replacement = ctx.ScrubbedByPath.get(currentPath);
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
            rebuildClonedValue(item, joinArrayPath(currentPath, idx), depth + 1, ancestors, ctx)
        );
    } else {
        const outObj: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            outObj[key] = rebuildClonedValue(propVal, joinObjectPath(currentPath, key), depth + 1, ancestors, ctx);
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
    collectLeaves(data, '', '', 0, maxDepth, options, new WeakSet<object>(), leaves);

    const vaultRef: { Vault?: PIIVault } = { Vault: options.Vault };
    const entityCounts: Partial<Record<PIIEntityType, number>> = {};
    const touchedPaths = new Set<string>();
    const scrubbedByPath = new Map<string, string>();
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
                const applied = applySpansToLeaf(leaf.Value, res.Spans, options, registry, vaultRef, entityCounts);
                scrubbedByPath.set(leaf.Path, applied.Scrubbed);
                redactionCount += applied.Count;
                touchedPaths.add(leaf.Path);
            }
        }
    }

    const rebuildCtx: RebuildContext = {
        MaxDepth: maxDepth,
        Options: options,
        Registry: registry,
        VaultRef: vaultRef,
        ScrubbedByPath: scrubbedByPath,
        TouchedPaths: touchedPaths,
        EntityCounts: entityCounts,
        RedactionCount: redactionCount,
    };
    const scrubbedData = rebuildClonedValue(data, '', 0, new WeakSet<object>(), rebuildCtx) as T;

    return {
        ScrubbedData: scrubbedData,
        RedactionCount: rebuildCtx.RedactionCount,
        TouchedPaths: Array.from(rebuildCtx.TouchedPaths),
        EntityCounts: rebuildCtx.EntityCounts,
        Vault: vaultRef.Vault,
        Stage2Used: stage2Used,
        Stage2Degraded: stage2Degraded,
    };
}
