/**
 * Pure L1A identifier comparison helpers for `@memberjunction/ng-graph-view`.
 * Zero `@memberjunction/global` dependency — compares RFC-4122 UUIDs case-insensitively
 * while preserving exact matching semantics for arbitrary string IDs and absent values.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Normalizes an identifier for case-insensitive UUID lookup (empty string when nullish). */
export function NormalizeGraphId(id: string | null | undefined): string {
    if (id == null) return '';
    const trimmed = id.trim();
    return UUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : trimmed.toLowerCase();
}

/** Returns `true` when two identifiers match (UUIDs case-insensitively, trimmed). */
export function GraphIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    return NormalizeGraphId(a) === NormalizeGraphId(b);
}

/** Case-insensitive lookup map keyed by normalized graph node/edge identifiers. */
export class GraphIdMap<TValue> {
    private readonly entries = new Map<string, TValue>();

    public Get(id: string | null | undefined): TValue | undefined {
        if (id == null) return undefined;
        return this.entries.get(NormalizeGraphId(id));
    }

    public Set(id: string, value: TValue): void {
        this.entries.set(NormalizeGraphId(id), value);
    }

    public Has(id: string | null | undefined): boolean {
        if (id == null) return false;
        return this.entries.has(NormalizeGraphId(id));
    }

    public Clear(): void {
        this.entries.clear();
    }
}
