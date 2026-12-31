/**
 * `{{ColumnName}}`, how an author marks a column in SQL the parser cannot read. The group keeps the
 * spaces around the name; trim it. Leaving them to the pattern as well makes it rescan long runs of
 * spaces.
 */
export const MARKER_PATTERN = /\{\{(\s*[^{}\s][^{}]*)\}\}/g;

export type ColumnMarkerReplacement =
    | { IsValid: true; SQL: string; Reason: null }
    | { IsValid: false; SQL: null; Reason: string };

/** The column names marked in `sql`, each once, in the order first met. */
export function ListColumnMarkers(sql: string): string[] {
    return [...new Set(Array.from(sql.matchAll(MARKER_PATTERN), match => match[1].trim()))];
}

/** True when a marker has a qualifier before it, such as `Cat.{{Name}}`. */
export function HasQualifiedMarker(sql: string): boolean {
    return /\.\s*\{\{/.test(sql);
}

/** `sql` with every marker replaced; fails, naming them, when `replace` returns `null` for any. */
export function ReplaceColumnMarkers(sql: string, replace: (column: string) => string | null): ColumnMarkerReplacement {
    const unknown = new Set<string>();
    const replaced = sql.replace(MARKER_PATTERN, (marker: string, captured: string) => {
        const column = captured.trim();
        const value = replace(column);
        if (value === null) unknown.add(column);
        return value ?? marker;
    });
    if (unknown.size === 0) return { IsValid: true, SQL: replaced, Reason: null };
    return { IsValid: false, SQL: null, Reason: `it marks columns that do not exist: ${[...unknown].join(', ')}` };
}

/**
 * The names among `columns` that appear in `sql` as whole words, in any case, outside its markers.
 * A match inside quoted text counts: the search cannot tell it from a column.
 */
export function FindUnmarkedColumnNames(sql: string, columns: Iterable<string>): string[] {
    const unmarked = sql.replace(MARKER_PATTERN, ' ');
    return Array.from(columns).filter(column => column.length > 0 && wholeWord(column).test(unmarked));
}

function wholeWord(name: string): RegExp {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
}
