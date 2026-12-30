import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramValidationIssue } from './types.js';

/**
 * Canonical identifier helpers for `@memberjunction/diagram-core`.
 *
 * Recognizes RFC-4122 UUIDs (and UUID-derived port IDs such as `<uuid>-input`
 * or `<uuid>:out`) and lowercases only the UUID portion so SQL Server uppercase
 * UUIDs and PostgreSQL lowercase UUIDs match cleanly while non-UUID opaque IDs
 * (`StepA` vs `stepa`) retain their exact caller-supplied case.
 */

const PURE_UUID_RE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const LEADING_UUID_PORT_RE = /^([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})([-:./].+)$/i;

/**
 * Returns the canonical lookup key for a diagram element or port identifier.
 * Lowercases recognized UUIDs (and leading UUID prefixes on derived port IDs)
 * while preserving exact case for opaque non-UUID strings.
 */
export function CanonicalDiagramKey(id: string | null | undefined): string {
    const trimmed = (id ?? '').trim();
    if (!trimmed) {
        return '';
    }
    if (PURE_UUID_RE.test(trimmed)) {
        return trimmed.toLowerCase();
    }
    const portMatch = LEADING_UUID_PORT_RE.exec(trimmed);
    if (portMatch && portMatch[1] && portMatch[2]) {
        return `${portMatch[1].toLowerCase()}${portMatch[2]}`;
    }
    return trimmed;
}

/**
 * Compares two diagram element identifiers using canonical UUID-aware equality.
 */
export function DiagramIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a == null || b == null) {
        return false;
    }
    const keyA = CanonicalDiagramKey(a);
    const keyB = CanonicalDiagramKey(b);
    return keyA.length > 0 && keyA === keyB;
}

/**
 * Map keyed by canonical diagram identifiers (UUID-case-insensitive, opaque-case-preserving).
 */
export class DiagramIdMap<TValue> {
    private readonly entries = new Map<string, TValue>();

    public Get(id: string | null | undefined): TValue | undefined {
        const key = CanonicalDiagramKey(id);
        return key ? this.entries.get(key) : undefined;
    }

    public Set(id: string, value: TValue): this {
        const key = CanonicalDiagramKey(id);
        if (key) {
            this.entries.set(key, value);
        }
        return this;
    }

    public Has(id: string | null | undefined): boolean {
        const key = CanonicalDiagramKey(id);
        return key ? this.entries.has(key) : false;
    }

    public Delete(id: string | null | undefined): boolean {
        const key = CanonicalDiagramKey(id);
        return key ? this.entries.delete(key) : false;
    }

    public Clear(): void {
        this.entries.clear();
    }

    public get Size(): number {
        return this.entries.size;
    }

    public Values(): IterableIterator<TValue> {
        return this.entries.values();
    }

    public Keys(): IterableIterator<string> {
        return this.entries.keys();
    }

    public Entries(): IterableIterator<[string, TValue]> {
        return this.entries.entries();
    }
}

/**
 * Set keyed by canonical diagram identifiers (UUID-case-insensitive, opaque-case-preserving).
 */
export class DiagramIdSet {
    private readonly keys = new Set<string>();

    public constructor(ids?: Iterable<string>) {
        if (ids) {
            for (const id of ids) {
                this.Add(id);
            }
        }
    }

    public Add(id: string): this {
        const key = CanonicalDiagramKey(id);
        if (key) {
            this.keys.add(key);
        }
        return this;
    }

    public Has(id: string | null | undefined): boolean {
        const key = CanonicalDiagramKey(id);
        return key ? this.keys.has(key) : false;
    }

    public Delete(id: string | null | undefined): boolean {
        const key = CanonicalDiagramKey(id);
        return key ? this.keys.delete(key) : false;
    }

    public Clear(): void {
        this.keys.clear();
    }

    public get Size(): number {
        return this.keys.size;
    }

    public ToArray(): string[] {
        return [...this.keys];
    }
}

// Same structural budget as the wire reader, including opaque data.
export const DIAGRAM_JSON_DEPTH = 128;
// Preserve 32 tokens per minimal placed node at the 10,000 element ceiling, including opaque data.
export const DIAGRAM_BASE_TOKENS = 320_000;
// §6.8 expanded ERD measures 606,243 tokens before defaults. Each of 24,000 ports
// can have eight scalar fields (key + value) and two object delimiters.
export const DIAGRAM_JSON_TOKENS = DIAGRAM_BASE_TOKENS + 24_000 * 18;

/** Hosts may lower the aggregate native token ceiling for individual operations. */
export function DiagramJsonTokenLimit(maxTokens = DIAGRAM_JSON_TOKENS): number {
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > DIAGRAM_JSON_TOKENS)
        FailDiagramValidation('$', 'invalid JSON token limit');
    return maxTokens;
}

const unsafe = new Set(['__proto__', 'constructor', 'prototype']);
type Fields = Record<string, unknown>;
function record(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class DiagramModelError extends Error {
    constructor(
        readonly Path: string,
        message: string,
        readonly Code: DiagramValidationIssue['Code'] = 'invalid-property',
    ) {
        super(`${Path}: ${message}`);
    }
}

export function FailDiagramValidation(path: string, message = 'invalid value', code?: DiagramValidationIssue['Code']): never {
    throw new DiagramModelError(path, message, code);
}

const geometryPath = /^\$\.(?:GridSize|(?:Nodes|Edges|Groups|Annotations|Pages|Layers)\[\d+\]\.(?:Order|ZIndex|Padding|HeaderHeight|StrokeWidth|Size\.(?:Width|Height)|(?:Position|Waypoints\[\d+\]|Anchor\.Point)\.[XY]))$/;

// Copy only data properties, including Proxy-backed plain records. Never call toJSON.
export function CopyDiagramData(input: Fields, validateGeometry = false, maxTokens?: number): unknown {
    const version = Object.getOwnPropertyDescriptor(input, 'SchemaVersion')?.value;
    if (version !== undefined && version !== 1 && version !== DIAGRAM_SCHEMA_VERSION) {
        if (typeof version === 'number' && Number.isInteger(version) && version > DIAGRAM_SCHEMA_VERSION) {
            FailDiagramValidation('$.SchemaVersion', `unsupported future diagram schema version ${version}`, 'future-schema-version');
        }
        FailDiagramValidation('$.SchemaVersion', 'unsupported diagram schema version', 'invalid-schema-version');
    }

    return copyData(input, validateGeometry, false, DiagramJsonTokenLimit(maxTokens));
}

function copyData(input: Fields, validateGeometry: boolean, hostSnapshot: boolean, maxTokens = DIAGRAM_BASE_TOKENS): unknown {
    let count = 0;
    function visit(value: unknown, depth: number, path: string): unknown {
        if (++count > maxTokens || depth > DIAGRAM_JSON_DEPTH) FailDiagramValidation(path, 'JSON complexity limit exceeded');
        if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return value;
        // Schema checks collect geometry issues with element IDs. Opaque values must remain JSON-safe.
        if (typeof value === 'number' && validateGeometry && geometryPath.test(path)) return value;
        // Match JSON fallback semantics for unrepresentable host array slots.
        if (hostSnapshot && (value === undefined || typeof value === 'function' || typeof value === 'symbol')) return null;
        if (value instanceof Date) {
            if (!Number.isFinite(Date.prototype.getTime.call(value))) FailDiagramValidation(path, 'invalid date');
            return Date.prototype.toISOString.call(value);
        }
        if (depth >= DIAGRAM_JSON_DEPTH || ++count > maxTokens)
            FailDiagramValidation(path, 'JSON complexity limit exceeded'); // Container closing token.
        if (Array.isArray(value)) {
            if (value.length > maxTokens - count) FailDiagramValidation(path, 'JSON token limit exceeded');
            if (Object.keys(value).length !== value.length) FailDiagramValidation(path, 'invalid array');
            const items: unknown[] = [];
            for (let i = 0; i < value.length; i++) {
                const entry = Object.getOwnPropertyDescriptor(value, i);
                if (!entry || !('value' in entry)) FailDiagramValidation(path + '[' + i + ']', 'invalid array element');
                items.push(visit(entry.value, depth + 1, path + '[' + i + ']'));
            }
            return items;
        }
        if (!record(value) || value instanceof Map || value instanceof Set) FailDiagramValidation(path, 'expected JSON data');
        const copy: Fields = {};
        for (const key of Object.keys(value)) {
            const entry = Object.getOwnPropertyDescriptor(value, key);
            if (unsafe.has(key) || !entry || !('value' in entry)) FailDiagramValidation(path + '.' + key, 'unsafe object key or accessor');
            if (entry.value === undefined) continue;
            if (hostSnapshot && (typeof entry.value === 'function' || typeof entry.value === 'symbol')) continue;
            count++; // Object key, followed by its value.
            copy[key] = visit(entry.value, depth + 1, path + '.' + key);
        }
        return copy;
    }
    return visit(input, 0, '$');
}

// S02 scoped IDs by kind. Keep node IDs (including derived ports) stable,
// reserve all original names and rewrite only typed references on the copy.
function upgradeLegacyIds(doc: DiagramDocument): void {
    const used = new DiagramIdSet(doc.Nodes.map(n => n.ID));
    const reserved = new DiagramIdSet([...doc.Nodes, ...doc.Groups, ...doc.Edges, ...(doc.Pages ?? []),
        ...(doc.Layers ?? []), ...(doc.Annotations ?? [])].map(item => item.ID));
    function rename(items: { ID: string }[], prefix: string): DiagramIdMap<string> {
        const replacements = new DiagramIdMap<string>();
        const local = new DiagramIdSet();
        let suffix = 0;
        for (const item of items) {
            const original = item.ID;
            if (local.Has(original)) {
                item.ID = replacements.Get(original) ?? original; // Same-kind duplicates still fail validation.
                continue;
            }
            local.Add(original);
            if (used.Has(original)) {
                do item.ID = prefix + '-' + ++suffix; while (reserved.Has(item.ID));
                replacements.Set(original, item.ID);
                reserved.Add(item.ID);
            }
            used.Add(item.ID);
        }
        return replacements;
    }
    const groups = rename(doc.Groups, 'group');
    const edges = rename(doc.Edges, 'edge');
    for (const n of doc.Nodes) if (n.GroupID) n.GroupID = groups.Get(n.GroupID) ?? n.GroupID;
    for (const g of doc.Groups) if (g.ParentGroupID) g.ParentGroupID = groups.Get(g.ParentGroupID) ?? g.ParentGroupID;
    for (const { Anchor: a } of doc.Annotations ?? []) {
        if (a?.Kind === 'group') a.ElementID = groups.Get(a.ElementID) ?? a.ElementID;
        if (a?.Kind === 'edge') a.ElementID = edges.Get(a.ElementID) ?? a.ElementID;
    }
    const model = doc.SemanticModel;
    if (model?.Kind === 'sequence') {
        for (const event of model.Events) if ('EdgeID' in event) event.EdgeID = edges.Get(event.EdgeID) ?? event.EdgeID;
    }
    if (model?.Kind === 'state') model.Transitions = model.Transitions.map(id => edges.Get(id) ?? id);
    function remap<T>(dictionary: Record<string, T>, ids: DiagramIdMap<string>): Record<string, T> {
        return Object.fromEntries(Object.entries(dictionary).map(([id, value]) => [ids.Get(id) ?? id, value]));
    }
    if (model?.Kind === 'class') model.Relationships = remap(model.Relationships, edges);
    if (model?.Kind === 'flowchart') model.Directions = remap(model.Directions, groups);
}

/** Materialize implicit legacy placement on a private copy, including for
 * controlled history comparisons against an unmodified host snapshot. */
export function UpgradeImplicitPlacement(doc: DiagramDocument): void {
    if (doc.SchemaVersion === undefined || doc.SchemaVersion === 1) upgradeLegacyIds(doc);
    if (doc.Pages && doc.Layers) return;
    const ids = new DiagramIdSet(
        [
            ...doc.Nodes,
            ...doc.Groups,
            ...doc.Edges,
            ...(doc.Annotations ?? []),
            ...doc.Nodes.flatMap((n) => n.Ports ?? []),
            ...(doc.Pages ?? []),
            ...(doc.Layers ?? []),
        ].map((item) => item.ID),
    );
    function fresh(prefix: string): string {
        let candidate = prefix;
        let suffix = 0;
        while (ids.Has(candidate) || DiagramIdsEqual(candidate, doc.ID)) candidate = prefix + '-' + ++suffix;
        return candidate;
    }
    doc.Pages ??= [{ ID: fresh('page'), Name: 'Page 1', Order: 0 }];
    if (!doc.Layers && doc.Pages.length === 1) {
        doc.Layers = [{ ID: fresh('layer'), PageID: doc.Pages[0]!.ID, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }];
    }
    if (doc.Pages.length === 1 && doc.Layers?.length === 1) {
        for (const item of [...doc.Nodes, ...doc.Edges, ...doc.Groups]) {
            item.PageID ??= doc.Pages[0]!.ID;
            item.LayerID ??= doc.Layers[0]!.ID;
        }
    }
}

interface GlobalWithCrypto {
    crypto?: { randomUUID?: () => string };
}

interface GlobalWithStructuredClone {
    structuredClone?: <T>(value: T) => T;
}

/**
 * Upgrade complete document snapshots before history comparison. For other
 * serializable diagram values, deep-clone using native `structuredClone`
 * when available, falling back to a data-only copy when encountering
 * Proxy-backed or non-structured-cloneable host metadata.
 */
export function CloneDiagramValue<T>(value: T): T {
    if (
        record(value) &&
        Object.hasOwn(value, 'ID') &&
        Object.hasOwn(value, 'Nodes') &&
        Object.hasOwn(value, 'Edges') &&
        Object.hasOwn(value, 'Groups')
    ) {
        const doc = CopyDiagramData(value) as DiagramDocument;
        UpgradeImplicitPlacement(doc);
        // Keep legacy records recognizable until the schema validator has
        // projected their fields and normalized unsupported colors.
        return doc as T;
    }
    const cloneFn = (globalThis as GlobalWithStructuredClone).structuredClone;
    if (typeof cloneFn === 'function') {
        try {
            return cloneFn(value);
        } catch {
            // Copy Proxy-backed data descriptors without calling host serialization hooks.
        }
    }
    const wrapper = copyData({ value }, false, true) as Fields;
    return wrapper.value as T;
}

/**
 * Generates a unique local diagram element identifier without Node-only imports.
 */
export function CreateDiagramId(prefix: string): string {
    const cryptoObj = (globalThis as GlobalWithCrypto).crypto;
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return `${prefix}_${cryptoObj.randomUUID()}`;
    }
    const randomPart = Math.random().toString(36).slice(2, 10);
    const timePart = Date.now().toString(36);
    return `${prefix}_${timePart}_${randomPart}`;
}
