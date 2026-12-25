/**
 * Two-pass cycle-safe structured JSON/object payload scrubber (`ScrubStructuredPayload`).
 *
 * Pass 1 traverses the object graph safely (`WeakSet<object>` active ancestor stack, path-safe
 * shared-node memoization, and a configurable `MaxNodes` budget), derives context words from
 * camelCase/snake_case property names, honors glob `AllowPaths`, unconditional `ForceRedactPaths`,
 * `SkipUUIDValues`, and `MaxDepth`.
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

/** Default maximum object/array node expansions per traversal pass during structured payload scrubbing. */
export const DEFAULT_MAX_STRUCTURED_NODES = 10_000; // Bounds dense cross-referenced object graphs against factorial/exponential blowup

const MAX_FORCED_SHARED_EXPANSIONS = 2; // Caps repeated expansions of shared non-cyclic objects inside JSON serialization to guarantee O(V + E)
const MIN_SCANNABLE_NUMERIC_LEAF = 1_000_000; // Minimum 7-digit integer threshold for numeric PII IDs (SSN/CC/NPI/ABA/DL/MRN)
const MIN_SCANNABLE_BIGINT_LEAF = 1_000_000n; // BigInt equivalent of 7-digit minimum numeric PII ID threshold
const FORCED_REDACTION_ENTITY_TYPE: PIIEntityType = 'CUSTOM:FORCED_REDACTION';

/** Batched detection callback invoked once per `ScrubStructuredPayload` execution. */
export type StructuredDetectBatchFn = (
    texts: readonly string[],
    options: readonly PIIDetectOptions[]
) => Promise<PIIDetectResult[]>;

interface CollectedLeaf {
    /** Containing object/array (`null` for a root primitive leaf). */
    Owner: object | null;
    /** Collision-free key within `Owner` (`K:<prop>` for objects, `F:<len>:<field>|I:<idx>` for arrays). */
    LeafKey: string;
    /** Human-readable dotted path used for `TouchedPaths` reporting. */
    Path: string;
    FieldName: string;
    Value: string;
    DerivedContextWords: string[];
}

interface NodeVisitBudget {
    Visited: number;
    MaxNodes: number;
}

interface NodeMemoStore<T> {
    ByObject: WeakMap<object, T>;
    ByArrayAndField: WeakMap<object, Map<string, T>>;
}

interface ScannedMemoEntry {
    Depth: number;
    HitMaxDepth: boolean;
    RewalkedOnce: boolean;
}

interface CloneMemoEntry {
    Value: unknown;
    Depth: number;
    HitMaxDepth: boolean;
    RewalkedOnce: boolean;
}

interface TraversalOutcome {
    HitMaxDepth: boolean;
    HitMaxNodes: boolean;
}

interface CloneOutcome extends TraversalOutcome {
    Value: unknown;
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

/** Strips trailing `[]` array bracket pairs from a normalized path segment. */
function stripTrailingArrayBrackets(segment: string): string {
    let end = segment.length;
    while (end >= 2 && segment.charCodeAt(end - 2) === 0x5b && segment.charCodeAt(end - 1) === 0x5d) {
        end -= 2;
    }
    return end === segment.length ? segment : segment.slice(0, end);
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
 * Sound conservative prefix check: returns `true` whenever ANY descendant of `pathSegs`
 * (via dot properties or array indexing) could match `patSegs`.
 */
function canPrefixMatchSegments(
    pathSegs: readonly string[],
    patSegs: readonly string[],
    pi: number,
    qi: number
): boolean {
    if (qi === patSegs.length) {
        return false;
    }
    if (patSegs[qi] === '**') {
        return true;
    }
    if (pi === pathSegs.length) {
        return true;
    }
    const seg = pathSegs[pi];
    const pat = patSegs[qi];
    if (pi < pathSegs.length - 1) {
        return matchSegment(seg, pat) && canPrefixMatchSegments(pathSegs, patSegs, pi + 1, qi + 1);
    }
    if (pat.includes('*')) {
        return true;
    }
    if (pat === seg) {
        return qi + 1 < patSegs.length;
    }
    return pat.length > seg.length && stripTrailingArrayBrackets(pat) === stripTrailingArrayBrackets(seg);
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

/** Returns `true` if any strict descendant of `currentPath` could match any pattern in `patterns`. */
function canSubtreeMatchAnyGlob(currentPath: string, patterns?: readonly string[]): boolean {
    if (!patterns || patterns.length === 0) {
        return false;
    }
    if (currentPath.length === 0) {
        return true;
    }
    const pathSegs = normalizeArrayIndices(currentPath).split('.');
    for (const pattern of patterns) {
        if (!pattern) {
            continue;
        }
        const patSegs = normalizeArrayIndices(pattern).split('.');
        if (canPrefixMatchSegments(pathSegs, patSegs, 0, 0)) {
            return true;
        }
    }
    return false;
}

/** Resolves a validated non-negative integer node budget from caller options. */
function resolveMaxNodes(value?: number): number {
    if (value === undefined || !Number.isFinite(value)) {
        return DEFAULT_MAX_STRUCTURED_NODES;
    }
    return Math.max(0, Math.floor(value));
}

function createNodeMemoStore<T>(): NodeMemoStore<T> {
    return {
        ByObject: new WeakMap<object, T>(),
        ByArrayAndField: new WeakMap<object, Map<string, T>>(),
    };
}

function getNodeMemo<T>(store: NodeMemoStore<T>, node: object, effectiveFieldName: string): T | undefined {
    if (!Array.isArray(node)) {
        return store.ByObject.get(node);
    }
    return store.ByArrayAndField.get(node)?.get(effectiveFieldName);
}

function setNodeMemo<T>(store: NodeMemoStore<T>, node: object, effectiveFieldName: string, entry: T): void {
    if (!Array.isArray(node)) {
        store.ByObject.set(node, entry);
        return;
    }
    let byField = store.ByArrayAndField.get(node);
    if (!byField) {
        byField = new Map<string, T>();
        store.ByArrayAndField.set(node, byField);
    }
    byField.set(effectiveFieldName, entry);
}

function makeObjectLeafKey(key: string): string {
    return `K:${key}`;
}

function makeArrayLeafKey(effectiveFieldName: string, index: number): string {
    return `F:${effectiveFieldName.length}:${effectiveFieldName}|I:${index}`;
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

/** Sanitizes an arbitrary JS subtree into a bounded, cycle-safe, DAG-bounded JSON-ready structure. */
function sanitizeForcedNodeForJson(
    node: unknown,
    depth: number,
    maxDepth: number,
    ancestors: WeakSet<object>,
    expandCounts: WeakMap<object, number>,
    budget: NodeVisitBudget
): unknown {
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
    if (depth >= maxDepth) {
        return '[MaxDepthExceeded]';
    }
    const priorCount = expandCounts.get(node) ?? 0;
    if (priorCount >= MAX_FORCED_SHARED_EXPANSIONS) {
        return '[SharedReference]';
    }
    if (budget.Visited >= budget.MaxNodes) {
        return '[MaxNodesExceeded]';
    }
    budget.Visited++;
    expandCounts.set(node, priorCount + 1);
    ancestors.add(node);
    let out: unknown;
    if (Array.isArray(node)) {
        out = node.map((item) =>
            sanitizeForcedNodeForJson(item, depth + 1, maxDepth, ancestors, expandCounts, budget)
        );
    } else {
        const rec: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
            defineSafeDataProperty(
                rec,
                k,
                sanitizeForcedNodeForJson(v, depth + 1, maxDepth, ancestors, expandCounts, budget)
            );
        }
        out = rec;
    }
    ancestors.delete(node);
    return out;
}

/** Converts any non-null JS value (including numbers, bigints, dates, and cyclic/dense subtrees) into a safe string for forced redaction. */
function serializeForcedValue(value: unknown, maxDepth: number, budget: NodeVisitBudget): string {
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
        const sanitized = sanitizeForcedNodeForJson(
            value,
            0,
            maxDepth,
            new WeakSet<object>(),
            new WeakMap<object, number>(),
            budget
        );
        return JSON.stringify(sanitized);
    }
    return String(value);
}

/**
 * Bounded `O(min(V + E, maxNodes))` BFS reservation pass marking all existing `[[PII:...]]`
 * placeholders across the input graph without revisiting shared or cyclic objects.
 */
function reserveTokensInStructuredValue(
    value: unknown,
    maxDepth: number,
    maxNodes: number,
    vault: PIIVault
): void {
    if (value === null || value === undefined) {
        return;
    }
    if (typeof value === 'string') {
        vault.ReserveTokens(value);
        return;
    }
    if (typeof value !== 'object' || value instanceof Date || value instanceof RegExp || maxNodes <= 0) {
        return;
    }
    const visited = new WeakSet<object>();
    visited.add(value);
    const queue: Array<{ Node: object; Depth: number }> = [{ Node: value, Depth: 0 }];
    let head = 0;
    let expanded = 0;

    while (head < queue.length && expanded < maxNodes) {
        const current = queue[head++];
        if (current.Depth >= maxDepth) {
            continue;
        }
        expanded++;
        const children = Array.isArray(current.Node)
            ? current.Node
            : Object.values(current.Node as Record<string, unknown>);
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (typeof child === 'string') {
                vault.ReserveTokens(child);
            } else if (
                typeof child === 'object' &&
                child !== null &&
                !(child instanceof Date) &&
                !(child instanceof RegExp) &&
                !visited.has(child)
            ) {
                visited.add(child);
                queue.push({ Node: child, Depth: current.Depth + 1 });
            }
        }
    }
}

interface StructuredVaultState {
    Vault?: PIIVault;
    TokensReserved: boolean;
    RootData: unknown;
    MaxDepth: number;
    MaxNodes: number;
}

/**
 * Immutably clones a value matched by `AllowPaths` without normal PII detection while still
 * honoring unconditional `ForceRedactPaths` on any nested descendant, plus cycle, depth, memo, and node-budget safety.
 */
function cloneUntouchedValue(
    value: unknown,
    currentPath: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): CloneOutcome {
    if (value === null || value === undefined) {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (currentPath.length > 0 && matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths)) {
        return {
            Value: applyForcedRedaction(value, currentPath, ctx),
            HitMaxDepth: false,
            HitMaxNodes: false,
        };
    }
    if (typeof value !== 'object') {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof Date) {
        return { Value: new Date(value.getTime()), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof RegExp) {
        return { Value: new RegExp(value.source, value.flags), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (ancestors.has(value)) {
        return { Value: '[Circular]', HitMaxDepth: false, HitMaxNodes: false };
    }
    if (depth >= ctx.MaxDepth) {
        return { Value: '[MaxDepthExceeded]', HitMaxDepth: true, HitMaxNodes: false };
    }

    const canMemo = !canSubtreeMatchAnyGlob(currentPath, ctx.Options.ForceRedactPaths);
    let rewalkedOnce = false;
    if (canMemo) {
        const cached = ctx.UntouchedMemo.get(value);
        if (cached !== undefined) {
            if (!cached.HitMaxDepth || depth >= cached.Depth || cached.RewalkedOnce) {
                return { Value: cached.Value, HitMaxDepth: cached.HitMaxDepth, HitMaxNodes: false };
            }
            rewalkedOnce = true;
        }
    }
    if (ctx.UntouchedBudget.Visited >= ctx.UntouchedBudget.MaxNodes) {
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    ctx.UntouchedBudget.Visited++;
    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    let cloned: unknown;
    if (Array.isArray(value)) {
        const arr: unknown[] = new Array(value.length);
        for (let idx = 0; idx < value.length; idx++) {
            const child = cloneUntouchedValue(value[idx], joinArrayPath(currentPath, idx), depth + 1, ancestors, ctx);
            arr[idx] = child.Value;
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
        cloned = arr;
    } else {
        const outObj: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            const child = cloneUntouchedValue(propVal, joinObjectPath(currentPath, key), depth + 1, ancestors, ctx);
            defineSafeDataProperty(outObj, key, child.Value);
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
        cloned = outObj;
    }
    ancestors.delete(value);

    if (canMemo && !hitMaxNodes) {
        ctx.UntouchedMemo.set(value, {
            Value: cloned,
            Depth: depth,
            HitMaxDepth: hitMaxDepth,
            RewalkedOnce: rewalkedOnce,
        });
    }
    return { Value: cloned, HitMaxDepth: hitMaxDepth, HitMaxNodes: hitMaxNodes };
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
                vaultState.MaxDepth,
                vaultState.MaxNodes,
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

interface CollectContext {
    MaxDepth: number;
    Options: StructuredScrubOptions;
    Budget: NodeVisitBudget;
    Leaves: CollectedLeaf[];
    CollectedKeysByOwner: WeakMap<object, Set<string>>;
    ScannedMemo: NodeMemoStore<ScannedMemoEntry>;
    TruncatedKeys: Set<string>;
}

/** Records a primitive leaf once per `(owner, leafKey)` so shared references never duplicate `DetectBatch` scans. */
function recordLeafIfNew(
    owner: object | null,
    leafKey: string,
    currentPath: string,
    fieldName: string,
    leafValue: string,
    ctx: CollectContext
): void {
    if (owner !== null) {
        let seen = ctx.CollectedKeysByOwner.get(owner);
        if (!seen) {
            seen = new Set<string>();
            ctx.CollectedKeysByOwner.set(owner, seen);
        }
        if (seen.has(leafKey)) {
            return;
        }
        seen.add(leafKey);
    }
    const derivedWords =
        (ctx.Options.UseFieldNameContextHints ?? true) ? SplitIdentifierToContextWords(fieldName) : [];
    ctx.Leaves.push({
        Owner: owner,
        LeafKey: leafKey,
        Path: currentPath,
        FieldName: fieldName,
        Value: leafValue,
        DerivedContextWords: derivedWords,
    });
}

/** Pass 1: collects eligible string and integer numeric leaves with cycle, depth, memoization, and node-budget safety. */
function collectLeaves(
    value: unknown,
    owner: object | null,
    leafKey: string,
    canonicalKey: string,
    currentPath: string,
    fieldName: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: CollectContext
): TraversalOutcome {
    if (value === null || value === undefined || depth > ctx.MaxDepth) {
        return { HitMaxDepth: depth > ctx.MaxDepth, HitMaxNodes: false };
    }
    if (currentPath.length > 0) {
        // Evaluate unconditional ForceRedactPaths BEFORE AllowPaths
        if (matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths)) {
            return { HitMaxDepth: false, HitMaxNodes: false }; // Unconditionally redacted in Pass 2
        }
        if (matchesAnyGlob(currentPath, ctx.Options.AllowPaths)) {
            return { HitMaxDepth: false, HitMaxNodes: false }; // Normal leaves skipped; forced descendants run in Pass 2
        }
    }
    if (typeof value === 'string') {
        if (value.length > 0 && !((ctx.Options.SkipUUIDValues ?? true) && IsExactUUID(value))) {
            recordLeafIfNew(owner, leafKey, currentPath, fieldName, value, ctx);
        }
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    const numericString = extractScannableNumericString(value, ctx.Options.ScanNumericLeaves ?? true);
    if (numericString !== null) {
        recordLeafIfNew(owner, leafKey, currentPath, fieldName, numericString, ctx);
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value !== 'object' || value instanceof Date || value instanceof RegExp) {
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (ancestors.has(value)) {
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (depth >= ctx.MaxDepth) {
        return { HitMaxDepth: true, HitMaxNodes: false };
    }

    const effectiveFieldName =
        Array.isArray(value) && (ctx.Options.UseFieldNameContextHints ?? true) ? fieldName : '';
    const canMemo =
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.AllowPaths) &&
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.ForceRedactPaths);
    let rewalkedOnce = false;
    if (canMemo) {
        const cached = getNodeMemo(ctx.ScannedMemo, value, effectiveFieldName);
        if (cached !== undefined) {
            if (!cached.HitMaxDepth || depth >= cached.Depth || cached.RewalkedOnce) {
                return { HitMaxDepth: cached.HitMaxDepth, HitMaxNodes: false };
            }
            rewalkedOnce = true;
        }
    }
    if (ctx.Budget.Visited >= ctx.Budget.MaxNodes) {
        ctx.TruncatedKeys.add(canonicalKey);
        return { HitMaxDepth: false, HitMaxNodes: true };
    }

    ctx.Budget.Visited++;
    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const child = collectLeaves(
                value[i],
                value,
                makeArrayLeafKey(effectiveFieldName, i),
                appendArrayCanonicalKey(canonicalKey, i),
                joinArrayPath(currentPath, i),
                fieldName,
                depth + 1,
                ancestors,
                ctx
            );
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
    } else {
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            const child = collectLeaves(
                propVal,
                value,
                makeObjectLeafKey(key),
                appendObjectCanonicalKey(canonicalKey, key),
                joinObjectPath(currentPath, key),
                key,
                depth + 1,
                ancestors,
                ctx
            );
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
    }
    ancestors.delete(value);

    if (canMemo && !hitMaxNodes) {
        setNodeMemo(ctx.ScannedMemo, value, effectiveFieldName, {
            Depth: depth,
            HitMaxDepth: hitMaxDepth,
            RewalkedOnce: rewalkedOnce,
        });
    }
    return { HitMaxDepth: hitMaxDepth, HitMaxNodes: hitMaxNodes };
}

interface RebuildContext {
    MaxDepth: number;
    MaxNodes: number;
    Options: StructuredScrubOptions;
    Registry: PIIRedactionOperatorRegistry;
    VaultState: StructuredVaultState;
    ScrubbedRootValue?: string;
    ScrubbedByOwner: WeakMap<object, Map<string, string>>;
    TruncatedKeys: ReadonlySet<string>;
    RebuildBudget: NodeVisitBudget;
    UntouchedBudget: NodeVisitBudget;
    ForcedSerializeBudget: NodeVisitBudget;
    RebuildMemo: NodeMemoStore<CloneMemoEntry>;
    UntouchedMemo: WeakMap<object, CloneMemoEntry>;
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
    const serialized = serializeForcedValue(value, ctx.MaxDepth, ctx.ForcedSerializeBudget);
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

/** Resolves the scrubbed replacement string for a primitive leaf, if any. */
function lookupScrubbedLeaf(owner: object | null, leafKey: string, ctx: RebuildContext): string | undefined {
    if (owner === null) {
        return ctx.ScrubbedRootValue;
    }
    return ctx.ScrubbedByOwner.get(owner)?.get(leafKey);
}

/** Pass 2: builds an immutable scrubbed clone of `value` with cycle, depth, memoization, and fail-safe node-budget guards. */
function rebuildClonedValue(
    value: unknown,
    owner: object | null,
    leafKey: string,
    canonicalKey: string,
    currentPath: string,
    fieldName: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): CloneOutcome {
    if (value === null || value === undefined) {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (currentPath.length > 0) {
        // Unconditional ForceRedactPaths MUST take precedence over AllowPaths
        if (matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths)) {
            return {
                Value: applyForcedRedaction(value, currentPath, ctx),
                HitMaxDepth: false,
                HitMaxNodes: false,
            };
        }
        if (matchesAnyGlob(currentPath, ctx.Options.AllowPaths)) {
            return cloneUntouchedValue(value, currentPath, depth, ancestors, ctx);
        }
    }
    if (typeof value === 'boolean') {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
        const replacement = lookupScrubbedLeaf(owner, leafKey, ctx);
        return {
            Value: replacement !== undefined ? replacement : value,
            HitMaxDepth: false,
            HitMaxNodes: false,
        };
    }
    if (value instanceof Date) {
        return { Value: new Date(value.getTime()), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof RegExp) {
        return { Value: new RegExp(value.source, value.flags), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value !== 'object') {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (ancestors.has(value)) {
        return { Value: '[Circular]', HitMaxDepth: false, HitMaxNodes: false };
    }
    if (depth >= ctx.MaxDepth) {
        return { Value: '[MaxDepthExceeded]', HitMaxDepth: true, HitMaxNodes: false };
    }
    if (ctx.TruncatedKeys.has(canonicalKey)) {
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    const effectiveFieldName =
        Array.isArray(value) && (ctx.Options.UseFieldNameContextHints ?? true) ? fieldName : '';
    const canMemo =
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.AllowPaths) &&
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.ForceRedactPaths);
    let rewalkedOnce = false;
    if (canMemo) {
        const cached = getNodeMemo(ctx.RebuildMemo, value, effectiveFieldName);
        if (cached !== undefined) {
            if (!cached.HitMaxDepth || depth >= cached.Depth || cached.RewalkedOnce) {
                return { Value: cached.Value, HitMaxDepth: cached.HitMaxDepth, HitMaxNodes: false };
            }
            rewalkedOnce = true;
        }
    }
    if (ctx.RebuildBudget.Visited >= ctx.RebuildBudget.MaxNodes) {
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    ctx.RebuildBudget.Visited++;
    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    let cloned: unknown;
    if (Array.isArray(value)) {
        const arr: unknown[] = new Array(value.length);
        for (let idx = 0; idx < value.length; idx++) {
            const child = rebuildClonedValue(
                value[idx],
                value,
                makeArrayLeafKey(effectiveFieldName, idx),
                appendArrayCanonicalKey(canonicalKey, idx),
                joinArrayPath(currentPath, idx),
                fieldName,
                depth + 1,
                ancestors,
                ctx
            );
            arr[idx] = child.Value;
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
        cloned = arr;
    } else {
        const outObj: Record<string, unknown> = {};
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            const child = rebuildClonedValue(
                propVal,
                value,
                makeObjectLeafKey(key),
                appendObjectCanonicalKey(canonicalKey, key),
                joinObjectPath(currentPath, key),
                key,
                depth + 1,
                ancestors,
                ctx
            );
            defineSafeDataProperty(outObj, key, child.Value);
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
        cloned = outObj;
    }
    ancestors.delete(value);

    if (canMemo && !hitMaxNodes) {
        setNodeMemo(ctx.RebuildMemo, value, effectiveFieldName, {
            Value: cloned,
            Depth: depth,
            HitMaxDepth: hitMaxDepth,
            RewalkedOnce: rewalkedOnce,
        });
    }
    return { Value: cloned, HitMaxDepth: hitMaxDepth, HitMaxNodes: hitMaxNodes };
}

/** Stores a scrubbed leaf result keyed by its owning object and collision-free leaf key. */
function storeScrubbedLeaf(
    leaf: CollectedLeaf,
    scrubbed: string,
    scrubbedByOwner: WeakMap<object, Map<string, string>>
): string | undefined {
    if (leaf.Owner === null) {
        return scrubbed;
    }
    let ownerMap = scrubbedByOwner.get(leaf.Owner);
    if (!ownerMap) {
        ownerMap = new Map<string, string>();
        scrubbedByOwner.set(leaf.Owner, ownerMap);
    }
    ownerMap.set(leaf.LeafKey, scrubbed);
    return undefined;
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
    const maxNodes = resolveMaxNodes(options.MaxNodes);
    const collectCtx: CollectContext = {
        MaxDepth: maxDepth,
        Options: options,
        Budget: { Visited: 0, MaxNodes: maxNodes },
        Leaves: [],
        CollectedKeysByOwner: new WeakMap<object, Set<string>>(),
        ScannedMemo: createNodeMemoStore<ScannedMemoEntry>(),
        TruncatedKeys: new Set<string>(),
    };
    collectLeaves(data, null, '', '', '', '', 0, new WeakSet<object>(), collectCtx);

    const vaultState: StructuredVaultState = {
        Vault: options.Vault,
        TokensReserved: false,
        RootData: data,
        MaxDepth: maxDepth,
        MaxNodes: maxNodes,
    };
    const entityCounts: Partial<Record<PIIEntityType, number>> = {};
    const touchedPaths = new Set<string>();
    const scrubbedByOwner = new WeakMap<object, Map<string, string>>();
    let scrubbedRootValue: string | undefined;
    let redactionCount = 0;
    let stage2Used = false;
    let stage2Degraded = false;

    if (collectCtx.Leaves.length > 0) {
        const baseContextWords = options.ContextWords ?? [];
        const batchOptions: PIIDetectOptions[] = collectCtx.Leaves.map((leaf) => ({
            ...options,
            FieldHint: leaf.FieldName || undefined,
            ContextWords:
                leaf.DerivedContextWords.length > 0
                    ? [...baseContextWords, ...leaf.DerivedContextWords]
                    : baseContextWords,
        }));
        const results = await detectBatchFn(
            collectCtx.Leaves.map((l) => l.Value),
            batchOptions
        );

        for (let i = 0; i < collectCtx.Leaves.length; i++) {
            const leaf = collectCtx.Leaves[i];
            const res = results[i];
            if (res.Stage2Used) {
                stage2Used = true;
            }
            if (res.Stage2Degraded) {
                stage2Degraded = true;
            }
            if (res.Spans.length > 0) {
                const applied = applySpansToLeaf(leaf.Value, res.Spans, options, registry, vaultState, entityCounts);
                const rootVal = storeScrubbedLeaf(leaf, applied.Scrubbed, scrubbedByOwner);
                if (rootVal !== undefined) {
                    scrubbedRootValue = rootVal;
                }
                redactionCount += applied.Count;
                touchedPaths.add(leaf.Path);
            }
        }
    }

    const rebuildCtx: RebuildContext = {
        MaxDepth: maxDepth,
        MaxNodes: maxNodes,
        Options: options,
        Registry: registry,
        VaultState: vaultState,
        ScrubbedRootValue: scrubbedRootValue,
        ScrubbedByOwner: scrubbedByOwner,
        TruncatedKeys: collectCtx.TruncatedKeys,
        RebuildBudget: { Visited: 0, MaxNodes: maxNodes },
        UntouchedBudget: { Visited: 0, MaxNodes: maxNodes },
        ForcedSerializeBudget: { Visited: 0, MaxNodes: maxNodes },
        RebuildMemo: createNodeMemoStore<CloneMemoEntry>(),
        UntouchedMemo: new WeakMap<object, CloneMemoEntry>(),
        TouchedPaths: touchedPaths,
        EntityCounts: entityCounts,
        RedactionCount: redactionCount,
    };
    const rebuilt = rebuildClonedValue(data, null, '', '', '', '', 0, new WeakSet<object>(), rebuildCtx);

    return {
        ScrubbedData: rebuilt.Value as T,
        RedactionCount: rebuildCtx.RedactionCount,
        TouchedPaths: Array.from(rebuildCtx.TouchedPaths),
        EntityCounts: rebuildCtx.EntityCounts,
        Vault: vaultState.Vault,
        Stage2Used: stage2Used,
        Stage2Degraded: stage2Degraded,
    };
}
