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

interface GlobalWithCrypto {
    crypto?: { randomUUID?: () => string };
}

interface GlobalWithStructuredClone {
    structuredClone?: <T>(value: T) => T;
}

/**
 * Deeply clones a plain serializable diagram value using native `structuredClone`
 * when available, falling back cleanly to JSON round-trip when encountering
 * Proxy-backed or non-structured-cloneable host metadata.
 */
export function CloneDiagramValue<T>(value: T): T {
    const cloneFn = (globalThis as GlobalWithStructuredClone).structuredClone;
    if (typeof cloneFn === 'function') {
        try {
            return cloneFn(value);
        } catch {
            // Fall through to JSON round-trip for Proxy-wrapped host Data payloads
        }
    }
    return JSON.parse(JSON.stringify(value)) as T;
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
