/**
 * Two-pass cycle-safe structured JSON/object payload scrubber (`ScrubStructuredPayload`).
 *
 * Pass 1 traverses the object graph safely (`WeakSet<object>` active ancestor stack, path-safe
 * shared-node memoization, and a repeat-expansion / optional `MaxNodes` budget), derives context
 * words from camelCase/snake_case property names, honors glob `AllowPaths`, unconditional
 * `ForceRedactPaths`, `SkipUUIDValues`, and `MaxDepth`.
 *
 * Pass 2 executes a SINGLE batched `DetectBatch()` call across all collected leaf strings
 * (amortizing Stage-2 calls) and returns an immutable scrubbed clone with telemetry and explicit
 * truncation signals (`Truncated`, `TruncatedPaths`).
 */

import { IsExactUUID } from '../normalizer/ImmunityMask.js';
import { GetProfileDefinition } from '../profiles.js';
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

/**
 * Default maximum repeat expansions of already-visited shared objects per traversal pass
 * when `MaxNodes` is omitted. Ordinary acyclic trees never consume this budget.
 */
export const DEFAULT_MAX_STRUCTURED_REPEAT_EXPANSIONS = 2_000; // Bounds dense shared-object DAGs and wildcard-globbed cliques without truncating ordinary trees

/** Unconditional numeric scan floor. Shorter identifiers need semantic context. */
export const MIN_SCANNABLE_NUMERIC_LEAF = 1_000_000; // Seven digits cover structured IDs including SSNs missing leading zeros.

/** BigInt equivalent of the 7-digit minimum numeric PII ID threshold. */
export const MIN_SCANNABLE_BIGINT_LEAF = 1_000_000n; // BigInt equivalent of 7-digit minimum numeric PII ID threshold
const MIN_PADDED_NINE_DIGIT_LEN = 7; // Minimum digit width for 7-8 digit numeric SSN/ABA leaves that lost leading zeros
const NINE_DIGIT_ID_LENGTH = 9; // Canonical digit width for US SSN, ITIN, and ABA routing numbers
const FORCED_REDACTION_ENTITY_TYPE: PIIEntityType = 'CUSTOM:FORCED_REDACTION';
// Plain lowercase/camelCase/snake_case ASCII schema identifiers skip Stage-2 NER extraction (Stage-1 still runs on every key)
const PLAIN_SCHEMA_KEY_REGEX = /^[a-z_][a-zA-Z_]{0,31}$/;

const PADDED_NINE_DIGIT_CONTEXT_WORDS: ReadonlySet<string> = new Set([
    'ssn',
    'social',
    'tin',
    'taxpayer',
    'itin',
    'ein',
    'fein',
    'routing',
    'aba',
    'ach',
    'transit',
]);

const TELEPHONY_FK_PREFIX_WORDS: ReadonlySet<string> = new Set([
    'phone',
    'telephone',
    'tel',
    'mobile',
    'fax',
    'sms',
    'contact',
    'call',
    'cell',
]);

const NUMERIC_ID_HINTS: ReadonlyMap<PIIEntityType, ReadonlySet<string>> = new Map([
    ['MRN', new Set(['mrn', 'medical', 'record', 'patient', 'chart', 'medicalrecordnumber', 'patientmrn'])],
    ['HEALTH_PLAN_ID', new Set(['health', 'plan', 'member', 'policy', 'subscriber', 'beneficiary', 'claim', 'healthplanid'])],
    ['FINANCIAL_ACCOUNT', new Set(['financial', 'fin', 'account', 'acct', 'iban', 'routing', 'accountnumber', 'financialaccount'])],
]);
const METRIC_WORDS = new Set(['age', 'count', 'page', 'limit', 'status', 'order', 'version', 'total']);

/** Batched detection callback invoked once per `ScrubStructuredPayload` execution. */
export type StructuredDetectBatchFn = (
    texts: readonly string[],
    options: readonly PIIDetectOptions[]
) => Promise<PIIDetectResult[]>;

type NonStringScalarKind = 'date' | 'numeric';

interface CollectedLeaf {
    /** Containing object/array (`null` for a root primitive leaf). */
    Owner: object | null;
    /** Collision-free key within `Owner` (`K:<prop>` for objects, `F:<len>:<field>|I:<idx>` for arrays). */
    LeafKey: string;
    FieldName: string;
    Value: string;
    ScalarKind?: NonStringScalarKind;
    DerivedContextWords: string[];
    SuppressStage2?: boolean;
}

interface CollectedKeyScan {
    Key: string;
    ParentFieldName: string;
    DerivedContextWords: string[];
    SuppressStage2: boolean;
}

interface CollectedObjectKey {
    Owner: object;
    Key: string;
    ScanIndex: number;
}

interface ResolvedNodeBudgets {
    MaxTotalNodes: number;
    MaxRepeatExpansions: number;
}

interface NodeVisitBudget {
    Visited: number;
    MaxTotalNodes: number;
    RepeatExpansions: number;
    MaxRepeatExpansions: number;
    SeenObjects: WeakSet<object>;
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

/** Splits an identifier into raw lowercased tokens while keeping plural `'s'` attached to acronyms (e.g. `SSNs`, `EINs`, `NPIs`, `PatientSSNs`). */
function splitRawIdentifierTokens(fieldName: string): string[] {
    if (!fieldName) {
        return [];
    }
    const spaced = fieldName
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/(?<=[A-Z])(?=[A-Z](?:[a-rt-z]|s[a-z]))/g, ' ')
        .replace(/[^A-Za-z0-9]+/g, ' ')
        .trim()
        .toLowerCase();
    return spaced.length === 0 ? [] : spaced.split(/\s+/);
}

/** Strips trailing numeric suffixes from an alphabetic word token (e.g. `phone1` -> `phone`, `ssns2` -> `ssns`). */
function stripTrailingTokenDigits(word: string): string | null {
    const match = /^([a-z]{2,})\d+$/.exec(word);
    return match ? match[1] : null;
}

/** Returns a singular stem for plural English/acronym tokens (`ssns` -> `ssn`, `eins` -> `ein`, `phones` -> `phone`, `npis` -> `npi`), or `null` when singular. */
function singularizeContextToken(word: string): string | null {
    if (word.length < 3 || !word.endsWith('s') || word.endsWith('ss') || word.endsWith('us')) {
        return null;
    }
    if (/(?:ch|sh|ss|x|z)es$/.test(word) && word.length >= 5) {
        return word.slice(0, -2);
    }
    if (word.endsWith('ies') && word.length >= 4) {
        return word.slice(0, -3) + 'y';
    }
    return word.slice(0, -1);
}

/** Expands raw identifier tokens with digit-stripped and singular stems in deterministic order. */
function expandIdentifierTokens(rawWords: readonly string[]): string[] {
    const expanded: string[] = [];
    for (const word of rawWords) {
        const digitStem = stripTrailingTokenDigits(word);
        const baseWord = digitStem ?? word;
        const singular = singularizeContextToken(baseWord);
        if (singular !== null) {
            expanded.push(singular);
        }
        if (digitStem !== null) {
            expanded.push(digitStem);
        }
        expanded.push(word);
    }
    return expanded;
}

/**
 * Splits a camelCase, PascalCase, snake_case, or kebab-case property name into lowercase context words.
 * Keeps trailing lowercase `'s'` attached to acronyms (`SSNs`, `EINs`, `NPIs`, `PatientSSNs`), strips
 * trailing numeric column indices (`Phone1` -> `['phone', 'phone1']`), and emits singular stems for
 * plural tokens (`ssns` -> `['ssn', 'ssns']`, `phones` -> `['phone', 'phones']`).
 * Example: `patientSocialSecurityNo` -> `['patient', 'social', 'security', 'no']`.
 */
export function SplitIdentifierToContextWords(fieldName: string): string[] {
    const rawWords = splitRawIdentifierTokens(fieldName);
    if (rawWords.length === 0) {
        return [];
    }
    return expandIdentifierTokens(rawWords);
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

function matchesAnyGlob(path: string, patterns?: readonly string[], pathSegments?: readonly string[]): boolean {
    if (!patterns || patterns.length === 0) {
        return false;
    }
    for (const pattern of patterns) {
        if (MatchesPathGlob(path, pattern)) {
            return true;
        }
        if (pathSegments && pathSegments.length > 0 && pattern) {
            const patSegs = normalizeArrayIndices(pattern).split('.');
            if (matchSegments(pathSegments, patSegs, 0, 0)) {
                return true;
            }
        }
    }
    return false;
}

/** Returns `true` if any strict descendant of `currentPath` could match any pattern in `patterns`. */
function canSubtreeMatchAnyGlob(
    currentPath: string,
    patterns?: readonly string[],
    pathSegments?: readonly string[]
): boolean {
    if (!patterns || patterns.length === 0) {
        return false;
    }
    if (currentPath.length === 0) {
        return true;
    }
    const splitPathSegs = normalizeArrayIndices(currentPath).split('.');
    for (const pattern of patterns) {
        if (!pattern) {
            continue;
        }
        const patSegs = normalizeArrayIndices(pattern).split('.');
        if (canPrefixMatchSegments(splitPathSegs, patSegs, 0, 0)) {
            return true;
        }
        if (pathSegments && pathSegments.length > 0 && canPrefixMatchSegments(pathSegments, patSegs, 0, 0)) {
            return true;
        }
    }
    return false;
}

/** Appends a single object property key segment (preserving dots inside keys like emails). */
function appendObjectPathSegment(parentSegments: readonly string[], key: string): string[] {
    return [...parentSegments, key];
}

/** Appends a normalized array bracket pair onto the last segment (matching `items[]` glob syntax). */
function appendArrayPathSegment(parentSegments: readonly string[]): string[] {
    if (parentSegments.length === 0) {
        return ['[]'];
    }
    const next = parentSegments.slice();
    next[next.length - 1] = `${next[next.length - 1]}[]`;
    return next;
}

/**
 * Resolves total-node and repeat-expansion budgets from the caller's `MaxNodes` option:
 * - Omitted / `NaN`: unlimited total nodes for ordinary trees; repeat expansions capped at `DEFAULT_MAX_STRUCTURED_REPEAT_EXPANSIONS`.
 * - `Infinity`: unlimited total nodes and repeat expansions.
 * - Finite number: caps both total nodes and repeat expansions at `Math.max(0, Math.floor(value))`.
 */
function resolveNodeBudgets(value?: number): ResolvedNodeBudgets {
    if (value === undefined || Number.isNaN(value)) {
        return {
            MaxTotalNodes: Number.POSITIVE_INFINITY,
            MaxRepeatExpansions: DEFAULT_MAX_STRUCTURED_REPEAT_EXPANSIONS,
        };
    }
    if (value === Number.POSITIVE_INFINITY) {
        return {
            MaxTotalNodes: Number.POSITIVE_INFINITY,
            MaxRepeatExpansions: Number.POSITIVE_INFINITY,
        };
    }
    const cap = value <= 0 ? 0 : Math.floor(value);
    return {
        MaxTotalNodes: cap,
        MaxRepeatExpansions: cap,
    };
}

function createNodeBudget(resolved: ResolvedNodeBudgets): NodeVisitBudget {
    return {
        Visited: 0,
        MaxTotalNodes: resolved.MaxTotalNodes,
        RepeatExpansions: 0,
        MaxRepeatExpansions: resolved.MaxRepeatExpansions,
        SeenObjects: new WeakSet<object>(),
    };
}

/**
 * Attempts to charge one object/array expansion against `budget`.
 * First visits to unique objects only check `MaxTotalNodes`; repeat visits to already-seen
 * objects also check `MaxRepeatExpansions`.
 */
function tryConsumeNodeBudget(
    budget: NodeVisitBudget,
    node: object
): { Allowed: boolean; Reason: 'ok' | 'max_nodes' | 'shared_reference' } {
    const isRepeat = budget.SeenObjects.has(node);
    if (budget.Visited >= budget.MaxTotalNodes) {
        return { Allowed: false, Reason: 'max_nodes' };
    }
    if (isRepeat && budget.RepeatExpansions >= budget.MaxRepeatExpansions) {
        return { Allowed: false, Reason: 'shared_reference' };
    }
    budget.Visited++;
    if (isRepeat) {
        budget.RepeatExpansions++;
    } else {
        budget.SeenObjects.add(node);
    }
    return { Allowed: true, Reason: 'ok' };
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

interface ForcedSerializationOutcome {
    Serialized: string;
    HitMaxDepth: boolean;
    HitNodeBudget: boolean;
    HitCircular: boolean;
}

interface ForcedSanitizeState {
    HitMaxDepth: boolean;
    HitNodeBudget: boolean;
    HitCircular: boolean;
}

/** Sanitizes an arbitrary JS subtree into a bounded, cycle-safe, DAG-bounded JSON-ready structure. */
function sanitizeForcedNodeForJson(
    node: unknown,
    depth: number,
    maxDepth: number,
    ancestors: WeakSet<object>,
    budget: NodeVisitBudget,
    state: ForcedSanitizeState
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
        state.HitCircular = true;
        return '[Circular]';
    }
    if (depth >= maxDepth) {
        state.HitMaxDepth = true;
        return '[MaxDepthExceeded]';
    }
    const consumption = tryConsumeNodeBudget(budget, node);
    if (!consumption.Allowed) {
        state.HitNodeBudget = true;
        return consumption.Reason === 'shared_reference' ? '[SharedReference]' : '[MaxNodesExceeded]';
    }
    ancestors.add(node);
    let out: unknown;
    if (Array.isArray(node)) {
        out = node.map((item) =>
            sanitizeForcedNodeForJson(item, depth + 1, maxDepth, ancestors, budget, state)
        );
    } else {
        const rec: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
            defineSafeDataProperty(
                rec,
                k,
                sanitizeForcedNodeForJson(v, depth + 1, maxDepth, ancestors, budget, state)
            );
        }
        out = rec;
    }
    ancestors.delete(node);
    return out;
}

/** Converts any non-null JS value (including numbers, bigints, dates, and cyclic/dense subtrees) into a safe string for forced redaction. */
function serializeForcedValue(
    value: unknown,
    maxDepth: number,
    budget: NodeVisitBudget
): ForcedSerializationOutcome {
    if (typeof value === 'string') {
        return { Serialized: value, HitMaxDepth: false, HitNodeBudget: false, HitCircular: false };
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return { Serialized: String(value), HitMaxDepth: false, HitNodeBudget: false, HitCircular: false };
    }
    if (value instanceof Date) {
        return {
            Serialized: formatDateForForcedSerialization(value),
            HitMaxDepth: false,
            HitNodeBudget: false,
            HitCircular: false,
        };
    }
    if (value instanceof RegExp) {
        return { Serialized: value.toString(), HitMaxDepth: false, HitNodeBudget: false, HitCircular: false };
    }
    if (typeof value === 'object' && value !== null) {
        const state: ForcedSanitizeState = { HitMaxDepth: false, HitNodeBudget: false, HitCircular: false };
        const sanitized = sanitizeForcedNodeForJson(
            value,
            0,
            maxDepth,
            new WeakSet<object>(),
            budget,
            state
        );
        return {
            Serialized: JSON.stringify(sanitized),
            HitMaxDepth: state.HitMaxDepth,
            HitNodeBudget: state.HitNodeBudget,
            HitCircular: state.HitCircular,
        };
    }
    return { Serialized: String(value), HitMaxDepth: false, HitNodeBudget: false, HitCircular: false };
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
        if (Array.isArray(current.Node)) {
            for (let i = 0; i < current.Node.length; i++) {
                const child = current.Node[i];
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
        } else {
            for (const [key, child] of Object.entries(current.Node as Record<string, unknown>)) {
                vault.ReserveTokens(key);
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
}

interface StructuredVaultState {
    Vault?: PIIVault;
    TokensReserved: boolean;
    RootData: unknown;
    MaxDepth: number;
    MaxTotalNodes: number;
}

/** Records a truncation event and its path in `ctx`. */
function recordTruncation(ctx: RebuildContext, currentPath: string): void {
    ctx.Truncated = true;
    ctx.TruncatedPaths.add(currentPath);
}

/**
 * Immutably clones a value matched by `AllowPaths` without normal PII detection while still
 * honoring unconditional `ForceRedactPaths` on any nested descendant, plus cycle, depth, memo, and node-budget safety.
 */
function cloneUntouchedValue(
    value: unknown,
    originalPath: string,
    originalSegments: readonly string[],
    scrubbedPath: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): CloneOutcome {
    if (value === null || value === undefined) {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (originalPath.length > 0 && matchesAnyGlob(originalPath, ctx.Options.ForceRedactPaths, originalSegments)) {
        return {
            Value: applyForcedRedaction(value, scrubbedPath, ctx),
            HitMaxDepth: false,
            HitMaxNodes: false,
        };
    }
    if (typeof value !== 'object') {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof Date) {
        return { Value: ctx.ScanDates ? value : new Date(value.getTime()), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof RegExp) {
        return { Value: new RegExp(value.source, value.flags), HitMaxDepth: false, HitMaxNodes: false };
    }
    if (ancestors.has(value)) {
        return { Value: '[Circular]', HitMaxDepth: false, HitMaxNodes: false };
    }
    if (depth >= ctx.MaxDepth) {
        recordTruncation(ctx, scrubbedPath);
        return { Value: '[MaxDepthExceeded]', HitMaxDepth: true, HitMaxNodes: false };
    }

    const canMemo = !canSubtreeMatchAnyGlob(originalPath, ctx.Options.ForceRedactPaths, originalSegments);
    let rewalkedOnce = false;
    if (canMemo) {
        const cached = ctx.UntouchedMemo.get(value);
        if (cached !== undefined) {
            if (!cached.HitMaxDepth || depth >= cached.Depth || cached.RewalkedOnce) {
                if (cached.HitMaxDepth) {
                    recordTruncation(ctx, scrubbedPath);
                }
                return { Value: cached.Value, HitMaxDepth: cached.HitMaxDepth, HitMaxNodes: false };
            }
            rewalkedOnce = true;
        }
    }
    if (!tryConsumeNodeBudget(ctx.UntouchedBudget, value).Allowed) {
        recordTruncation(ctx, scrubbedPath);
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    let cloned: unknown;
    if (Array.isArray(value)) {
        const arr: unknown[] = new Array(value.length);
        const childSegments = appendArrayPathSegment(originalSegments);
        for (let idx = 0; idx < value.length; idx++) {
            const child = cloneUntouchedValue(
                value[idx],
                joinArrayPath(originalPath, idx),
                childSegments,
                joinArrayPath(scrubbedPath, idx),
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
            const child = cloneUntouchedValue(
                propVal,
                joinObjectPath(originalPath, key),
                appendObjectPathSegment(originalSegments, key),
                joinObjectPath(scrubbedPath, key),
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
                vaultState.MaxTotalNodes,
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

/** Returns true when derived field-name context words indicate a 9-digit SSN, ITIN, EIN, or ABA routing identifier. */
function hasNineDigitIdContext(derivedWords: readonly string[]): boolean {
    for (let i = 0; i < derivedWords.length; i++) {
        const word = derivedWords[i];
        if (PADDED_NINE_DIGIT_CONTEXT_WORDS.has(word)) {
            return true;
        }
        if (i + 1 < derivedWords.length) {
            const next = derivedWords[i + 1];
            if (
                (word === 'tax' && next === 'id') ||
                (word === 'direct' && next === 'deposit') ||
                (word === 'employer' && next === 'identification')
            ) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Returns derived field-name context words for a leaf, suppressing positive field-name hints for
 * count metrics (`*Count`, `*Counts`) and telephony relational foreign-key IDs (`phoneId`, `mobileId`,
 * `contactId`, `callId`) so CRM counts and record IDs never boost bare numeric candidates.
 */
function deriveEffectiveFieldContextWords(fieldName: string, useHints: boolean): string[] {
    if (!useHints) {
        return [];
    }
    const rawWords = splitRawIdentifierTokens(fieldName);
    if (rawWords.length === 0) {
        return [];
    }
    const lastRaw = rawWords[rawWords.length - 1];
    const lastBase = stripTrailingTokenDigits(lastRaw) ?? lastRaw;
    if (lastBase === 'count' || lastBase === 'counts') {
        return [];
    }
    if ((lastBase === 'id' || lastBase === 'ids') && rawWords.length >= 2) {
        const prevRaw = rawWords[rawWords.length - 2];
        const prevBase = stripTrailingTokenDigits(prevRaw) ?? prevRaw;
        const prevSingular = singularizeContextToken(prevBase) ?? prevBase;
        if (TELEPHONY_FK_PREFIX_WORDS.has(prevBase) || TELEPHONY_FK_PREFIX_WORDS.has(prevSingular)) {
            return [];
        }
    }
    return expandIdentifierTokens(rawWords);
}

/**
 * Matches short integer identifiers by whole words. Before policy resolution (e.g. discovery
 * and failure cleanup), callers can omit entity types to consider all supported identifiers.
 */
export function HasNumericIdentifierContext(
    fieldName: string,
    entityTypes?: readonly PIIEntityType[],
    contextWords: readonly string[] = [],
    useFieldHints = true
): boolean {
    const words = SplitIdentifierToContextWords(fieldName);
    // A general patient/member hint must never promote fields like PatientAge or MemberCount.
    if (words.some(word => METRIC_WORDS.has(word))) {
        return false;
    }
    for (const [type, hints] of NUMERIC_ID_HINTS) {
        if (entityTypes && !entityTypes.includes(type)) {
            continue;
        }
        if ((useFieldHints && words.some(word => hints.has(word))) || contextWords.some(word => hints.has(word.toLowerCase()))) {
            return true;
        }
    }
    return false;
}

/** Keeps the seven-digit structured scan independent of optional semantic ID detection. */
function extractRawNumericDigits(value: number | bigint, fieldName: string, ctx: CollectContext): string | null {
    if (ctx.Options.ScanNumericLeaves === false || value < 0 || (typeof value === 'number' && !Number.isSafeInteger(value))) {
        return null;
    }
    const structured = typeof value === 'number' ? value >= MIN_SCANNABLE_NUMERIC_LEAF : value >= MIN_SCANNABLE_BIGINT_LEAF;
    if (structured) {
        return String(value);
    }
    const isIdentifier = ctx.ScanShortIDs && HasNumericIdentifierContext(
        fieldName, ctx.EntityTypes, ctx.Options.ContextWords, ctx.Options.UseFieldNameContextHints
    );
    return isIdentifier ? String(value) : null;
}

/** Left-pads 7-8 digit numeric leaves to 9 digits when field-name words match SSN, ITIN, or ABA routing context. */
function maybePadNineDigitNumericLeaf(digits: string, derivedWords: readonly string[]): string {
    if (
        digits.length >= MIN_PADDED_NINE_DIGIT_LEN &&
        digits.length < NINE_DIGIT_ID_LENGTH &&
        hasNineDigitIdContext(derivedWords)
    ) {
        return digits.padStart(NINE_DIGIT_ID_LENGTH, '0');
    }
    return digits;
}

/** Original field and local hints for a scalar projected into a flat array, such as a JSON token. */
export interface StructuredScalarContext {
    FieldName: string;
    ContextWords: readonly string[];
    IsKey?: boolean;
}

interface CollectContext {
    ScalarContexts?: WeakMap<object, readonly StructuredScalarContext[]>;
    MaxDepth: number;
    Options: StructuredScrubOptions;
    EntityTypes: readonly PIIEntityType[];
    ScanShortIDs: boolean;
    ScanDates: boolean;
    Budget: NodeVisitBudget;
    Leaves: CollectedLeaf[];
    CollectedKeysByOwner: WeakMap<object, Set<string>>;
    KeyScans: CollectedKeyScan[];
    KeyScanIndexByPair: Map<string, number>;
    ObjectKeys: CollectedObjectKey[];
    CollectedObjectKeysByOwner: WeakMap<object, Set<string>>;
    ScannedMemo: NodeMemoStore<ScannedMemoEntry>;
    TruncatedKeys: Set<string>;
}

/** Records a primitive leaf once per `(owner, leafKey)` so shared references never duplicate `DetectBatch` scans. */
function recordLeafIfNew(
    owner: object | null,
    leafKey: string,
    fieldName: string,
    leafValue: string,
    ctx: CollectContext,
    context?: StructuredScalarContext,
    scalarKind?: NonStringScalarKind,
    precomputedDerivedWords?: string[]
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
        precomputedDerivedWords ??
        deriveEffectiveFieldContextWords(fieldName, ctx.Options.UseFieldNameContextHints ?? true);
    ctx.Leaves.push({
        Owner: owner,
        LeafKey: leafKey,
        FieldName: fieldName,
        Value: leafValue,
        ScalarKind: scalarKind,
        DerivedContextWords: context?.ContextWords.length ? [...derivedWords, ...context.ContextWords] : derivedWords,
        SuppressStage2: context?.IsKey && PLAIN_SCHEMA_KEY_REGEX.test(leafValue),
    });
}

/**
 * Records an object property name once per `(owner, key)` and deduplicates the underlying
 * detection work across repeated `(parentFieldName, key)` pairs.
 */
function recordObjectKeyIfNew(
    owner: object,
    key: string,
    parentFieldName: string,
    ctx: CollectContext
): void {
    if (key.length === 0 || ((ctx.Options.SkipUUIDValues ?? true) && IsExactUUID(key))) {
        return;
    }
    let seen = ctx.CollectedObjectKeysByOwner.get(owner);
    if (!seen) {
        seen = new Set<string>();
        ctx.CollectedObjectKeysByOwner.set(owner, seen);
    }
    if (seen.has(key)) {
        return;
    }
    seen.add(key);

    const pairKey = `${parentFieldName.length}:${parentFieldName}|${key}`;
    let scanIndex = ctx.KeyScanIndexByPair.get(pairKey);
    if (scanIndex === undefined) {
        scanIndex = ctx.KeyScans.length;
        ctx.KeyScanIndexByPair.set(pairKey, scanIndex);
        ctx.KeyScans.push({
            Key: key,
            ParentFieldName: parentFieldName,
            DerivedContextWords: deriveEffectiveFieldContextWords(
                parentFieldName,
                ctx.Options.UseFieldNameContextHints ?? true
            ),
            SuppressStage2: PLAIN_SCHEMA_KEY_REGEX.test(key),
        });
    }
    ctx.ObjectKeys.push({ Owner: owner, Key: key, ScanIndex: scanIndex });
}

/** Pass 1 collects eligible scalar leaves and keys with cycle, depth, memoization, and node-budget safety. */
function collectLeaves(
    value: unknown,
    owner: object | null,
    leafKey: string,
    canonicalKey: string,
    currentPath: string,
    currentSegments: readonly string[],
    fieldName: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: CollectContext,
    context?: StructuredScalarContext
): TraversalOutcome {
    if (value === null || value === undefined || depth > ctx.MaxDepth) {
        return { HitMaxDepth: depth > ctx.MaxDepth, HitMaxNodes: false };
    }
    if (currentPath.length > 0) {
        // Evaluate unconditional ForceRedactPaths BEFORE AllowPaths
        if (matchesAnyGlob(currentPath, ctx.Options.ForceRedactPaths, currentSegments)) {
            return { HitMaxDepth: false, HitMaxNodes: false }; // Unconditionally redacted in Pass 2
        }
        if (matchesAnyGlob(currentPath, ctx.Options.AllowPaths, currentSegments)) {
            return { HitMaxDepth: false, HitMaxNodes: false }; // Normal leaves skipped; forced descendants run in Pass 2
        }
    }
    if (typeof value === 'string') {
        if (value.length > 0 && !((ctx.Options.SkipUUIDValues ?? true) && IsExactUUID(value))) {
            recordLeafIfNew(owner, leafKey, fieldName, value, ctx, context);
        }
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (value instanceof Date) {
        if (ctx.ScanDates && !Number.isNaN(value.getTime())) {
            recordLeafIfNew(owner, leafKey, fieldName, value.toISOString(), ctx, context, 'date');
        }
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
        const rawDigits = extractRawNumericDigits(value, fieldName, ctx);
        if (rawDigits !== null) {
            const words = deriveEffectiveFieldContextWords(fieldName, ctx.Options.UseFieldNameContextHints ?? true);
            recordLeafIfNew(owner, leafKey, fieldName, maybePadNineDigitNumericLeaf(rawDigits, words), ctx, context, 'numeric', words);
        }
        return { HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value !== 'object' || value instanceof RegExp) {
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
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.AllowPaths, currentSegments) &&
        !canSubtreeMatchAnyGlob(currentPath, ctx.Options.ForceRedactPaths, currentSegments);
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
    if (!tryConsumeNodeBudget(ctx.Budget, value).Allowed) {
        ctx.TruncatedKeys.add(canonicalKey);
        return { HitMaxDepth: false, HitMaxNodes: true };
    }

    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    if (Array.isArray(value)) {
        const childSegments = appendArrayPathSegment(currentSegments);
        const contexts = ctx.ScalarContexts?.get(value);
        for (let i = 0; i < value.length; i++) {
            const child = collectLeaves(
                value[i],
                value,
                makeArrayLeafKey(effectiveFieldName, i),
                appendArrayCanonicalKey(canonicalKey, i),
                joinArrayPath(currentPath, i),
                childSegments,
                contexts?.[i]?.FieldName ?? fieldName,
                depth + 1,
                ancestors,
                ctx,
                contexts?.[i]
            );
            hitMaxDepth = hitMaxDepth || child.HitMaxDepth;
            hitMaxNodes = hitMaxNodes || child.HitMaxNodes;
        }
    } else {
        for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
            const childPath = joinObjectPath(currentPath, key);
            const childSegments = appendObjectPathSegment(currentSegments, key);
            const isForced = matchesAnyGlob(childPath, ctx.Options.ForceRedactPaths, childSegments);
            const isAllowed = !isForced && matchesAnyGlob(childPath, ctx.Options.AllowPaths, childSegments);
            if (!isAllowed) {
                recordObjectKeyIfNew(value, key, fieldName, ctx);
            }
            const child = collectLeaves(
                propVal,
                value,
                makeObjectLeafKey(key),
                appendObjectCanonicalKey(canonicalKey, key),
                childPath,
                childSegments,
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
    ScanDates: boolean;
    Options: StructuredScrubOptions;
    Registry: PIIRedactionOperatorRegistry;
    VaultState: StructuredVaultState;
    ScrubbedRootValue?: string;
    ScrubbedByOwner: WeakMap<object, Map<string, string>>;
    ScrubbedKeysByOwner: WeakMap<object, Map<string, string>>;
    TruncatedKeys: ReadonlySet<string>;
    RebuildBudget: NodeVisitBudget;
    UntouchedBudget: NodeVisitBudget;
    ForcedSerializeBudget: NodeVisitBudget;
    RebuildMemo: NodeMemoStore<CloneMemoEntry>;
    UntouchedMemo: WeakMap<object, CloneMemoEntry>;
    TouchedPaths: Set<string>;
    Truncated: boolean;
    TruncatedPaths: Set<string>;
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    RedactionCount: number;
}

interface ResolvedOutputEntry {
    OriginalKey: string;
    OutputKey: string;
    Value: unknown;
    WasRewritten: boolean;
}

/** Returns a collision-free output property name against both already-assigned rewritten keys and unchanged sibling keys. */
function makeCollisionSafeOutputKey(
    candidate: string,
    usedKeys: ReadonlySet<string>,
    reservedKeys: ReadonlySet<string>
): string {
    if (!usedKeys.has(candidate) && !reservedKeys.has(candidate)) {
        return candidate;
    }
    let suffix = 2;
    while (usedKeys.has(`${candidate}_${suffix}`) || reservedKeys.has(`${candidate}_${suffix}`)) {
        suffix++;
    }
    return `${candidate}_${suffix}`;
}

/** Resolves final collision-safe output keys for an object while honoring `AllowPaths` on original paths. */
function resolveObjectOutputEntries(
    obj: Record<string, unknown>,
    originalPath: string,
    originalSegments: readonly string[],
    ctx: RebuildContext
): ResolvedOutputEntry[] {
    const entries = Object.entries(obj);
    const keyReplacements = ctx.ScrubbedKeysByOwner.get(obj);
    const reservedKeys = new Set<string>();
    const rawReplacements: Array<string | undefined> = new Array(entries.length);

    for (let i = 0; i < entries.length; i++) {
        const key = entries[i][0];
        const childOriginalPath = joinObjectPath(originalPath, key);
        const childSegments = appendObjectPathSegment(originalSegments, key);
        const isForced = matchesAnyGlob(childOriginalPath, ctx.Options.ForceRedactPaths, childSegments);
        const isAllowed = !isForced && matchesAnyGlob(childOriginalPath, ctx.Options.AllowPaths, childSegments);
        const replacement = isAllowed ? undefined : keyReplacements?.get(key);
        if (replacement === undefined || replacement === key) {
            reservedKeys.add(key);
        } else {
            rawReplacements[i] = replacement;
        }
    }

    const usedKeys = new Set<string>();
    const resolved: ResolvedOutputEntry[] = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
        const [origKey, propVal] = entries[i];
        const replacement = rawReplacements[i];
        if (replacement === undefined) {
            resolved[i] = { OriginalKey: origKey, OutputKey: origKey, Value: propVal, WasRewritten: false };
        } else {
            const outputKey = makeCollisionSafeOutputKey(replacement, usedKeys, reservedKeys);
            usedKeys.add(outputKey);
            resolved[i] = { OriginalKey: origKey, OutputKey: outputKey, Value: propVal, WasRewritten: true };
        }
    }
    return resolved;
}

/** Applies unconditional forced redaction to any non-null value (primitive, Date, RegExp, or subtree). */
function applyForcedRedaction(value: unknown, scrubbedPath: string, ctx: RebuildContext): string {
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
    const serializedOutcome = serializeForcedValue(value, ctx.MaxDepth, ctx.ForcedSerializeBudget);
    if (
        serializedOutcome.HitMaxDepth ||
        serializedOutcome.HitNodeBudget ||
        (Operator.IsReversible && serializedOutcome.HitCircular)
    ) {
        recordTruncation(ctx, scrubbedPath);
    }
    const forcedSpan: PIISpan = {
        Start: 0,
        End: serializedOutcome.Serialized.length,
        EntityType: FORCED_REDACTION_ENTITY_TYPE,
        Score: 1,
        Priority: 100,
    };
    ctx.RedactionCount++;
    ctx.TouchedPaths.add(scrubbedPath);
    ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] =
        (ctx.EntityCounts[FORCED_REDACTION_ENTITY_TYPE] ?? 0) + 1;
    return Operator.Apply({
        OriginalValue: serializedOutcome.Serialized,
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
    originalPath: string,
    originalSegments: readonly string[],
    scrubbedPath: string,
    fieldName: string,
    depth: number,
    ancestors: WeakSet<object>,
    ctx: RebuildContext
): CloneOutcome {
    if (value === null || value === undefined) {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (originalPath.length > 0) {
        // Unconditional ForceRedactPaths MUST take precedence over AllowPaths (always matched on originalPath)
        if (matchesAnyGlob(originalPath, ctx.Options.ForceRedactPaths, originalSegments)) {
            return {
                Value: applyForcedRedaction(value, scrubbedPath, ctx),
                HitMaxDepth: false,
                HitMaxNodes: false,
            };
        }
        if (matchesAnyGlob(originalPath, ctx.Options.AllowPaths, originalSegments)) {
            return cloneUntouchedValue(value, originalPath, originalSegments, scrubbedPath, depth, ancestors, ctx);
        }
    }
    if (typeof value === 'boolean') {
        return { Value: value, HitMaxDepth: false, HitMaxNodes: false };
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ||
        (ctx.ScanDates && value instanceof Date)) {
        const replacement = lookupScrubbedLeaf(owner, leafKey, ctx);
        if (replacement !== undefined) {
            ctx.TouchedPaths.add(scrubbedPath);
        }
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
        recordTruncation(ctx, scrubbedPath);
        return { Value: '[MaxDepthExceeded]', HitMaxDepth: true, HitMaxNodes: false };
    }
    if (ctx.TruncatedKeys.has(canonicalKey)) {
        recordTruncation(ctx, scrubbedPath);
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    const effectiveFieldName =
        Array.isArray(value) && (ctx.Options.UseFieldNameContextHints ?? true) ? fieldName : '';
    const canMemo =
        !canSubtreeMatchAnyGlob(originalPath, ctx.Options.AllowPaths, originalSegments) &&
        !canSubtreeMatchAnyGlob(originalPath, ctx.Options.ForceRedactPaths, originalSegments);
    let rewalkedOnce = false;
    if (canMemo) {
        const cached = getNodeMemo(ctx.RebuildMemo, value, effectiveFieldName);
        if (cached !== undefined) {
            if (!cached.HitMaxDepth || depth >= cached.Depth || cached.RewalkedOnce) {
                if (cached.HitMaxDepth) {
                    recordTruncation(ctx, scrubbedPath);
                }
                return { Value: cached.Value, HitMaxDepth: cached.HitMaxDepth, HitMaxNodes: false };
            }
            rewalkedOnce = true;
        }
    }
    if (!tryConsumeNodeBudget(ctx.RebuildBudget, value).Allowed) {
        recordTruncation(ctx, scrubbedPath);
        return { Value: '[MaxNodesExceeded]', HitMaxDepth: false, HitMaxNodes: true };
    }

    ancestors.add(value);
    let hitMaxDepth = false;
    let hitMaxNodes = false;
    let cloned: unknown;
    if (Array.isArray(value)) {
        const arr: unknown[] = new Array(value.length);
        const childSegments = appendArrayPathSegment(originalSegments);
        for (let idx = 0; idx < value.length; idx++) {
            const child = rebuildClonedValue(
                value[idx],
                value,
                makeArrayLeafKey(effectiveFieldName, idx),
                appendArrayCanonicalKey(canonicalKey, idx),
                joinArrayPath(originalPath, idx),
                childSegments,
                joinArrayPath(scrubbedPath, idx),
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
        const resolvedEntries = resolveObjectOutputEntries(
            value as Record<string, unknown>,
            originalPath,
            originalSegments,
            ctx
        );
        for (const entry of resolvedEntries) {
            const childOriginalPath = joinObjectPath(originalPath, entry.OriginalKey);
            const childOriginalSegments = appendObjectPathSegment(originalSegments, entry.OriginalKey);
            const childScrubbedPath = joinObjectPath(scrubbedPath, entry.OutputKey);
            if (entry.WasRewritten) {
                ctx.TouchedPaths.add(childScrubbedPath);
            }
            const child = rebuildClonedValue(
                entry.Value,
                value,
                makeObjectLeafKey(entry.OriginalKey),
                appendObjectCanonicalKey(canonicalKey, entry.OriginalKey),
                childOriginalPath,
                childOriginalSegments,
                childScrubbedPath,
                entry.OriginalKey,
                depth + 1,
                ancestors,
                ctx
            );
            defineSafeDataProperty(outObj, entry.OutputKey, child.Value);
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

/** Stores a scrubbed object property name keyed by its owning object and original key. */
function storeScrubbedObjectKey(
    owner: object,
    originalKey: string,
    scrubbedKey: string,
    scrubbedKeysByOwner: WeakMap<object, Map<string, string>>
): void {
    let ownerMap = scrubbedKeysByOwner.get(owner);
    if (!ownerMap) {
        ownerMap = new Map<string, string>();
        scrubbedKeysByOwner.set(owner, ownerMap);
    }
    ownerMap.set(originalKey, scrubbedKey);
}

/**
 * Pass-1 plan produced by {@link PrepareStructuredScrub} so callers (such as `ScrubPIIStage`)
 * can merge leaf and nested-key texts from multiple records into a single `DetectBatch()` call
 * before applying transformations via {@link ApplyPreparedStructuredScrub}.
 */
export interface PreparedStructuredScrub<T> {
    /** Origin of a collected non-string root scalar. Nested leaves do not change the root column type. */
    readonly RootScalarKind?: NonStringScalarKind;
    /** Batched leaf strings and nested object keys to pass to `DetectBatch()`. */
    readonly BatchTexts: readonly string[];
    /** Per-entry detection options with derived `FieldHint` and `ContextWords`. */
    readonly BatchOptions: readonly PIIDetectOptions[];
    /** `true` when Pass 1 encountered `MaxDepth` or node-budget truncation. */
    readonly HasTruncation: boolean;
    /** Phantom type marker tying the plan to the original input type `T`. */
    readonly OriginalData: T;
}

interface PreparedStructuredScrubInternal {
    readonly MaxDepth: number;
    readonly ResolvedBudgets: ResolvedNodeBudgets;
    readonly RootFieldName: string;
    readonly BaseOptions: StructuredScrubOptions;
    readonly CollectCtx: CollectContext;
}

const PREPARED_SCRUB_INTERNALS = new WeakMap<PreparedStructuredScrub<unknown>, PreparedStructuredScrubInternal>();

/** Builds the Pass-1 batch text/options arrays from collected leaves and object keys. */
function buildPreparedBatchInputs(
    collectCtx: CollectContext,
    options: StructuredScrubOptions
): { BatchTexts: string[]; BatchOptions: PIIDetectOptions[] } {
    const leafCount = collectCtx.Leaves.length;
    const keyScanCount = collectCtx.KeyScans.length;
    if (leafCount === 0 && keyScanCount === 0) {
        return { BatchTexts: [], BatchOptions: [] };
    }

    const baseContextWords = options.ContextWords ?? [];
    const batchTexts: string[] = new Array(leafCount + keyScanCount);
    const batchOptions: PIIDetectOptions[] = new Array(leafCount + keyScanCount);

    for (let i = 0; i < leafCount; i++) {
        const leaf = collectCtx.Leaves[i];
        batchTexts[i] = leaf.Value;
        batchOptions[i] = {
            ...options,
            FieldHint: leaf.FieldName || undefined,
            ...(leaf.SuppressStage2 ? { EnableStage2: 'Off' as const } : {}),
            ContextWords:
                leaf.DerivedContextWords.length > 0
                    ? [...baseContextWords, ...leaf.DerivedContextWords]
                    : baseContextWords,
        };
    }
    for (let k = 0; k < keyScanCount; k++) {
        const keyScan = collectCtx.KeyScans[k];
        batchTexts[leafCount + k] = keyScan.Key;
        batchOptions[leafCount + k] = {
            ...options,
            FieldHint: keyScan.ParentFieldName || undefined,
            ContextWords:
                keyScan.DerivedContextWords.length > 0
                    ? [...baseContextWords, ...keyScan.DerivedContextWords]
                    : baseContextWords,
            ...(keyScan.SuppressStage2 ? { EnableStage2: 'Off' as const } : {}),
        };
    }

    return { BatchTexts: batchTexts, BatchOptions: batchOptions };
}

/**
 * Pass 1 of structured PII scrubbing: traverses `data` safely (with optional `rootFieldName`
 * supplying column/field context for root primitives and root arrays), collects scannable
 * string, numeric, bigint and date leaves and nested object keys, and returns the exact batch inputs
 * to feed into `DetectBatch()`. Optional scalar contexts are indexed by array identity and original
 * position so skipped leaves and duplicate values cannot shift or share detection hints.
 */
export function PrepareStructuredScrub<T>(
    data: T,
    options: StructuredScrubOptions = {},
    rootFieldName: string = '',
    scalarContexts?: WeakMap<object, readonly StructuredScalarContext[]>
): PreparedStructuredScrub<T> {
    const maxDepth = options.MaxDepth ?? DEFAULT_MAX_STRUCTURED_DEPTH;
    const resolvedBudgets = resolveNodeBudgets(options.MaxNodes);
    const entityTypes = options.EntityTypes ?? GetProfileDefinition(options.Profile ?? 'StructuredPII').EntityTypes;
    const collectCtx: CollectContext = {
        ScalarContexts: scalarContexts,
        MaxDepth: maxDepth,
        Options: options,
        EntityTypes: entityTypes,
        ScanShortIDs: entityTypes.some(type => NUMERIC_ID_HINTS.has(type)),
        ScanDates: entityTypes.includes('DATE_TIME'),
        Budget: createNodeBudget(resolvedBudgets),
        Leaves: [],
        CollectedKeysByOwner: new WeakMap<object, Set<string>>(),
        KeyScans: [],
        KeyScanIndexByPair: new Map<string, number>(),
        ObjectKeys: [],
        CollectedObjectKeysByOwner: new WeakMap<object, Set<string>>(),
        ScannedMemo: createNodeMemoStore<ScannedMemoEntry>(),
        TruncatedKeys: new Set<string>(),
    };
    // Keep the same array identity key in both passes when the caller supplies a root hint.
    const effectiveRootField = rootFieldName || (collectCtx.ScanShortIDs || collectCtx.ScanDates ? options.FieldHint ?? '' : '');
    const outcome = collectLeaves(
        data,
        null,
        '',
        '',
        '',
        [],
        effectiveRootField,
        0,
        new WeakSet<object>(),
        collectCtx
    );
    const { BatchTexts, BatchOptions } = buildPreparedBatchInputs(collectCtx, options);
    const prepared: PreparedStructuredScrub<T> = {
        RootScalarKind: collectCtx.Leaves[0]?.Owner === null ? collectCtx.Leaves[0].ScalarKind : undefined,
        BatchTexts,
        BatchOptions,
        HasTruncation: outcome.HitMaxDepth || outcome.HitMaxNodes,
        OriginalData: data,
    };
    PREPARED_SCRUB_INTERNALS.set(prepared as PreparedStructuredScrub<unknown>, {
        MaxDepth: maxDepth,
        ResolvedBudgets: resolvedBudgets,
        RootFieldName: effectiveRootField,
        BaseOptions: options,
        CollectCtx: collectCtx,
    });
    return prepared;
}

/**
 * Pass 2 of structured PII scrubbing: applies operator transformations from `detectResults`
 * (aligned 1:1 with `prepared.BatchTexts`) and rebuilds an immutable scrubbed clone of `data`.
 */
export function ApplyPreparedStructuredScrub<T>(
    prepared: PreparedStructuredScrub<T>,
    detectResults: readonly PIIDetectResult[],
    registry: PIIRedactionOperatorRegistry,
    overrideOptions?: StructuredScrubOptions
): StructuredScrubResult<T> {
    const internal = PREPARED_SCRUB_INTERNALS.get(prepared as PreparedStructuredScrub<unknown>);
    if (!internal) {
        throw new Error('ApplyPreparedStructuredScrub received an invalid PreparedStructuredScrub handle.');
    }
    const { MaxDepth: maxDepth, ResolvedBudgets: resolvedBudgets, RootFieldName: rootFieldName, CollectCtx: collectCtx } = internal;
    const options: StructuredScrubOptions = overrideOptions
        ? { ...internal.BaseOptions, ...overrideOptions }
        : internal.BaseOptions;
    const data = prepared.OriginalData;

    const vaultState: StructuredVaultState = {
        Vault: options.Vault,
        TokensReserved: false,
        RootData: data,
        MaxDepth: maxDepth,
        MaxTotalNodes: resolvedBudgets.MaxTotalNodes,
    };
    const entityCounts: Partial<Record<PIIEntityType, number>> = {};
    const touchedPaths = new Set<string>();
    const scrubbedByOwner = new WeakMap<object, Map<string, string>>();
    const scrubbedKeysByOwner = new WeakMap<object, Map<string, string>>();
    let scrubbedRootValue: string | undefined;
    let redactionCount = 0;
    let stage2Used = false;
    let stage2Degraded = false;

    const leafCount = collectCtx.Leaves.length;
    const keyScanCount = collectCtx.KeyScans.length;
    if (leafCount > 0 || keyScanCount > 0) {
        for (let i = 0; i < leafCount; i++) {
            const leaf = collectCtx.Leaves[i];
            const res = detectResults[i];
            if (!res) {
                continue;
            }
            if (res.Stage2Used) {
                stage2Used = true;
            }
            if (res.Stage2Degraded) {
                stage2Degraded = true;
            }
            if (res.Spans.length > 0) {
                // Dates are atomic. Even a calendar-only match must vault the full ISO timestamp
                // and leave no time or timezone suffix outside the replacement token.
                const spans = leaf.ScalarKind === 'date'
                    ? [{ ...res.Spans[0], Start: 0, End: leaf.Value.length }]
                    : res.Spans;
                const applied = applySpansToLeaf(leaf.Value, spans, options, registry, vaultState, entityCounts);
                const rootVal = storeScrubbedLeaf(leaf, applied.Scrubbed, scrubbedByOwner);
                if (rootVal !== undefined) {
                    scrubbedRootValue = rootVal;
                }
                redactionCount += applied.Count;
            }
        }

        for (let k = 0; k < keyScanCount; k++) {
            const res = detectResults[leafCount + k];
            if (!res) {
                continue;
            }
            if (res.Stage2Used) {
                stage2Used = true;
            }
            if (res.Stage2Degraded) {
                stage2Degraded = true;
            }
        }

        for (const objKey of collectCtx.ObjectKeys) {
            const res = detectResults[leafCount + objKey.ScanIndex];
            if (res && res.Spans.length > 0) {
                const applied = applySpansToLeaf(objKey.Key, res.Spans, options, registry, vaultState, entityCounts);
                storeScrubbedObjectKey(objKey.Owner, objKey.Key, applied.Scrubbed, scrubbedKeysByOwner);
                redactionCount += applied.Count;
            }
        }
    }

    const rebuildCtx: RebuildContext = {
        MaxDepth: maxDepth,
        ScanDates: collectCtx.ScanDates,
        Options: options,
        Registry: registry,
        VaultState: vaultState,
        ScrubbedRootValue: scrubbedRootValue,
        ScrubbedByOwner: scrubbedByOwner,
        ScrubbedKeysByOwner: scrubbedKeysByOwner,
        TruncatedKeys: collectCtx.TruncatedKeys,
        RebuildBudget: createNodeBudget(resolvedBudgets),
        UntouchedBudget: createNodeBudget(resolvedBudgets),
        ForcedSerializeBudget: createNodeBudget(resolvedBudgets),
        RebuildMemo: createNodeMemoStore<CloneMemoEntry>(),
        UntouchedMemo: new WeakMap<object, CloneMemoEntry>(),
        TouchedPaths: touchedPaths,
        Truncated: false,
        TruncatedPaths: new Set<string>(),
        EntityCounts: entityCounts,
        RedactionCount: redactionCount,
    };
    const rebuilt = rebuildClonedValue(
        data,
        null,
        '',
        '',
        '',
        [],
        '',
        rootFieldName,
        0,
        new WeakSet<object>(),
        rebuildCtx
    );

    return {
        ScrubbedData: rebuilt.Value as T,
        RedactionCount: rebuildCtx.RedactionCount,
        TouchedPaths: Array.from(rebuildCtx.TouchedPaths),
        EntityCounts: rebuildCtx.EntityCounts,
        Vault: vaultState.Vault,
        Stage2Used: stage2Used,
        Stage2Degraded: stage2Degraded,
        Truncated: rebuildCtx.Truncated,
        TruncatedPaths: Array.from(rebuildCtx.TruncatedPaths),
    };
}

/**
 * Recursively scrubs PII from an arbitrary JSON/object graph (both leaf values and object
 * property names) in two passes using a single batched `detectBatchFn` invocation and returns
 * an immutable scrubbed clone.
 */
export async function ScrubStructuredPayload<T>(
    data: T,
    detectBatchFn: StructuredDetectBatchFn,
    registry: PIIRedactionOperatorRegistry,
    options: StructuredScrubOptions = {}
): Promise<StructuredScrubResult<T>> {
    const prepared = PrepareStructuredScrub(data, options);
    const results =
        prepared.BatchTexts.length > 0
            ? await detectBatchFn(prepared.BatchTexts, prepared.BatchOptions)
            : [];
    return ApplyPreparedStructuredScrub(prepared, results, registry, options);
}
