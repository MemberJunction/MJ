/**
 * Pure L1A identifier comparison helpers for `@memberjunction/ng-kanban`.
 * Zero `@memberjunction/global` dependency.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Normalizes an identifier for case-insensitive UUID lookup (empty string when nullish). */
export function NormalizeKanbanId(id: string | null | undefined): string {
    if (id == null) return '';
    const trimmed = id.trim();
    return UUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : trimmed.toLowerCase();
}

/** Returns `true` when two card/column identifiers match case-insensitively. */
export function KanbanIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    return NormalizeKanbanId(a) === NormalizeKanbanId(b);
}

/** Case-insensitive set of Kanban identifiers (matching `UUIDSet` semantics without `@memberjunction/global`). */
export class KanbanIdSet {
    private readonly keys = new Set<string>();

    constructor(initial?: Iterable<string>) {
        if (initial) {
            for (const id of initial) {
                this.Add(id);
            }
        }
    }

    public Add(id: string): void {
        this.keys.add(NormalizeKanbanId(id));
    }

    public Has(id: string): boolean {
        return this.keys.has(NormalizeKanbanId(id));
    }

    public Delete(id: string): boolean {
        return this.keys.delete(NormalizeKanbanId(id));
    }

    public get Size(): number {
        return this.keys.size;
    }
}
