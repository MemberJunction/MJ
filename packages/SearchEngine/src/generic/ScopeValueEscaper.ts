/**
 * @fileoverview Per-lane value escapers — §5.4, "the security core".
 *
 * A scope filter is a string template. Every dimension value that reaches it is interpolated into
 * a syntax with its own quoting rules, and until now nothing escaped anything: an author was
 * expected to remember. That is the wrong default in both directions — it puts the obligation on
 * the person least likely to be thinking about injection, and it fails silently when forgotten.
 *
 * So escaping here is **automatic and keyed off the lane**, with an explicit, greppable opt-out.
 * The renderer escapes every interpolated context value for the lane it is rendering into; an
 * author who genuinely needs a raw value writes `contextRaw.…` instead of `context.…`, which shows
 * up in a grep and in review.
 *
 * WHY DEFAULT-ON IS SAFE TO ADD TO AN EXISTING SYSTEM
 *
 * Because §5.4 also prohibits `freetext` in any filter position, a value that reaches a restricting
 * filter is a uuid, enum, int, iso-date or bool. **None of those grammars can contain a character
 * any of these escapers would change.** So for every legitimate value the escaper is a no-op, and
 * existing templates keep rendering byte-for-byte what they rendered before. The escaper only alters
 * output when a value contains a quote, a backslash or a control character — that is, when something
 * has already gone wrong. That is what makes this deployable without touching a single template.
 *
 * WHY THE EXISTING `json` / `jsoninline` FILTERS CANNOT SERVE
 *
 * They escape `"` and `\` — they do not escape `'`, which is the quote character both the SQL and
 * the OData lanes use. A value passed through `jsoninline` is still perfectly capable of closing a
 * single-quoted SQL literal.
 *
 * @module @memberjunction/search-engine
 */

import { EscapeSQLString } from '@memberjunction/global';

/**
 * The filter dialect a lane consumes, which determines how a value must be escaped.
 *
 * `none` is for positions that are NOT filters — `UserSearchString`, query transforms — where the
 * value becomes search text rather than syntax, and escaping would corrupt the query rather than
 * protect it.
 */
export type ScopeLaneKind = 'sql' | 'odata' | 'json' | 'filter_by' | 'esdsl' | 'path' | 'none';

/**
 * Escape a value for a single-quoted **T-SQL** literal.
 *
 * Doubling `'` is the whole of it — SQL Server has no backslash escape, so a backslash is data.
 * Control characters are stripped rather than encoded: they cannot appear in any permitted value
 * grammar, and leaving them in a predicate invites parser-level surprises.
 */
export function EscapeSqlLiteral(value: string): string {
    return EscapeSQLString(value).replace(/[\b\n\r\t\x1a]/g, '');
}

/**
 * Escape a value for a single-quoted **OData** string literal (Azure AI Search `$filter`).
 *
 * OData v4 also escapes `'` by doubling. Azure additionally treats a backslash as an escape inside
 * some function arguments, so it is doubled too — harmless for values that contain none, which is
 * every legitimate value.
 */
export function EscapeODataLiteral(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/[\0\b\n\r\t\x1a]/g, '');
}

/**
 * Escape a value for placement inside a double-quoted **JSON** string.
 *
 * Deliberately escapes only what JSON requires, without adding the surrounding quotes: templates
 * write `"{{ context.X }}"` and supply their own. Returning a quoted string here would produce
 * `""value""` in every existing template.
 */
export function EscapeJsonValue(value: string): string {
    // JSON.stringify handles quotes, backslashes, control chars and unicode correctly; strip the
    // quotes it adds so the result drops into an author-supplied pair.
    const quoted = JSON.stringify(value);
    return quoted.slice(1, -1);
}

/**
 * Escape a value for a **Typesense `filter_by`** clause.
 *
 * Neutralises the value delimiter (backtick — Typesense has no documented escape for it, so it is
 * removed) and the boolean operator sequences `&&` / `||`. Everything else is left alone.
 *
 * An earlier version also stripped the character class `[&|:[]()]`, which **corrupted legitimate
 * values**: an `iso-date` dimension carrying a time (`2026-07-28T10:30:00Z`) came back as
 * `2026-07-28T103000Z`, so the filter silently matched nothing. Found by probing the "no-op on
 * legitimate values" claim rather than by review. The contract here mirrors the SQL escaper's:
 * neutralise the delimiter and assume the template quoted the value, exactly as a SQL template must
 * supply its own single quotes.
 */
export function EscapeFilterByLiteral(value: string): string {
    return value.replace(/`/g, '').replace(/&&/g, '').replace(/\|\|/g, '').replace(/[\0\b\n\r\t\x1a]/g, '');
}

/**
 * Why a value cannot be a **storage path segment**, or null when it can: it IS `..` or `.` (ignoring
 * surrounding whitespace, as the FolderPath guard reads segments), or it contains a separator (`/` or a
 * backslash). A value that merely contains `..` (`Acme..Inc`) is one ordinary segment: without a separator
 * it cannot climb out of the folder. A legitimate segment value (a uuid, an enum, an int) is none of these.
 */
function pathSegmentProblem(value: string): string | null {
    // Judged as it would be interpolated: control characters are stripped first, so `.\0.` is `..`.
    const segment = stripPathControlCharacters(value).trim();
    if (segment === '..') return 'it is ".." (path traversal)';
    if (segment === '.') return 'it is "." (the enclosing folder)';
    if (/[/\\]/.test(value)) return 'it contains a path separator';
    return null;
}

/** The control characters a path segment loses before it is interpolated. */
function stripPathControlCharacters(value: string): string {
    return value.replace(/[\0\b\n\r\t\x1a]/g, '');
}

/**
 * Escape a value for a **storage path segment** (`FolderPath`).
 *
 * Path traversal is the risk, not quoting. A value that is `..` or `.`, or contains a separator, is
 * REFUSED (this throws) rather than stripped: stripping turned `..` into nothing and `../other` into
 * `other`, so `clients/{{ context.X }}` rendered `clients/` (every client's folder) or another
 * client's folder — a wider or different bound, silently. `.` names the enclosing folder, so it widens
 * the same way. Control characters are still removed. Every legitimate value (uuid, enum, int,
 * iso-date, bool, and a name such as `Acme..Inc`) is returned unchanged.
 *
 * @throws {Error} when the value is `..` or `.`, or contains `/` or a backslash
 */
export function EscapePathSegment(value: string): string {
    const problem = pathSegmentProblem(value);
    if (problem) {
        throw new Error(`a value interpolated into a storage path was refused because ${problem}: ${JSON.stringify(value.substring(0, 80))}`);
    }
    return stripPathControlCharacters(value);
}

/**
 * Stands in for a refused path value until the template is rendered. The renderer escapes the WHOLE
 * context up front, including keys the template never reads, so refusing there would fail a path for
 * a value it does not use. The marker defers the refusal: `RenderScopeTemplate` throws only when it
 * reaches the output. It starts with NUL, which no escaped value can contain (control characters are
 * stripped), so finding it in a rendering always means a refused value was interpolated.
 */
const REFUSED_PATH_VALUE_MARKER = '\u0000mj-refused-path-value\u0000';

/** True when a `path`-lane rendering interpolated a value {@link EscapePathSegment} refuses. */
export function RenderedPathHasRefusedValue(rendered: string): boolean {
    return rendered.includes('\u0000');
}

/** {@link EscapePathSegment} for the up-front context escape: the marker instead of a throw. */
function escapePathSegmentDeferred(value: string): string {
    return pathSegmentProblem(value) ? REFUSED_PATH_VALUE_MARKER : EscapePathSegment(value);
}

/** Escaper for each lane kind. `none`/`esdsl` pass through — see below. */
const ESCAPERS: Record<ScopeLaneKind, (v: string) => string> = {
    sql: EscapeSqlLiteral,
    odata: EscapeODataLiteral,
    json: EscapeJsonValue,
    filter_by: EscapeFilterByLiteral,
    path: escapePathSegmentDeferred,
    // Elasticsearch/OpenSearch DSL is JSON, so JSON escaping is the correct rule for it.
    esdsl: EscapeJsonValue,
    // Not a filter position: the value becomes query text, and escaping would corrupt the search.
    none: (v) => v,
};

/**
 * Escape one value for a lane. Non-strings are returned untouched — numbers and booleans have no
 * syntax to break, and re-typing them to strings here would change how templates render them.
 */
export function EscapeScopeValue(value: unknown, kind: ScopeLaneKind): unknown {
    if (typeof value !== 'string') return value;
    return ESCAPERS[kind](value);
}

/**
 * Recursively escape every string inside a context value for a lane.
 *
 * Arrays are mapped element-wise, which is what makes `{{ ids | join("','") }}` safe: each member
 * is escaped before the join, so a member cannot terminate the literal and inject a clause.
 */
export function EscapeScopeValueDeep(value: unknown, kind: ScopeLaneKind): unknown {
    if (Array.isArray(value)) return value.map((v) => EscapeScopeValueDeep(v, kind));
    if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = EscapeScopeValueDeep(v, kind);
        return out;
    }
    return EscapeScopeValue(value, kind);
}

/**
 * Map a lane's existing `IndexType` to the dialect its filter is written in.
 *
 * §5.5 proposed a new `MetadataFilterKind` column for this. It turned out to be unnecessary:
 * `IndexType` already carries the information — every provider dispatches on it to decide whether a
 * lane is even theirs — so a second column would be a redundant field to keep in sync, wrong on
 * every pre-existing row until backfilled, and a new thing for authors to get wrong. Deriving is
 * strictly better. If a deployment ever needs to override the derivation, THEN add the column as an
 * override rather than as the source of truth.
 *
 * `Other` maps to `json` rather than to `none`: an unknown external index is the case we know least
 * about, so it gets escaping rather than a pass. Choosing `none` there would mean the least-understood
 * lane is the only unprotected one.
 */
export function LaneKindForIndexType(indexType: string | null | undefined): ScopeLaneKind {
    switch (indexType) {
        case 'AzureAISearch': return 'odata';
        case 'Typesense': return 'filter_by';
        case 'Elasticsearch':
        case 'OpenSearch': return 'esdsl';
        case 'Vector': return 'json';
        default: return 'json';
    }
}

/**
 * Extracts dimension names referenced under `SecondaryScopes` inside a Nunjucks interpolation
 * expression (e.g. `context.SecondaryScopes.StartDateISO`, `contextRaw.SecondaryScopes['StartDateISO']`).
 * Uses a linear scan without nested quantifiers (safe against ReDoS).
 */
function extractSecondaryScopeDimensionRefs(expr: string): string[] {
    const refs: string[] = [];
    const marker = 'SecondaryScopes';
    let searchFrom = 0;
    while (searchFrom < expr.length) {
        const idx = expr.indexOf(marker, searchFrom);
        if (idx === -1) break;
        const nextPos = idx + marker.length;
        if (nextPos >= expr.length) break;
        const ch = expr[nextPos];
        if (ch === '.') {
            let end = nextPos + 1;
            while (end < expr.length && /[A-Za-z0-9_$]/.test(expr[end])) {
                end++;
            }
            if (end > nextPos + 1) {
                refs.push(expr.slice(nextPos + 1, end));
            }
            searchFrom = end;
        } else if (ch === '[') {
            let pos = nextPos + 1;
            while (pos < expr.length && (expr[pos] === ' ' || expr[pos] === '\t')) pos++;
            const quote = expr[pos];
            if (quote === "'" || quote === '"') {
                const closeQuote = expr.indexOf(quote, pos + 1);
                if (closeQuote > pos + 1) {
                    refs.push(expr.slice(pos + 1, closeQuote));
                    searchFrom = closeQuote + 1;
                    continue;
                }
            }
            searchFrom = nextPos + 1;
        } else {
            searchFrom = nextPos;
        }
    }
    return refs;
}

/**
 * Scans a filter template linearly for `{{ ... }}` interpolations referencing any dimension name in
 * `freetextDimensionNames` that appear OUTSIDE a string literal for `laneKind` (SEC-08).
 *
 * Escaping only protects values placed inside string quotes (e.g., `Field eq '{{ context.SecondaryScopes.X }}'`).
 * Interpolating a `freetext` dimension unquoted (e.g., `CreatedAt ge {{ context.SecondaryScopes.StartDateISO }}`)
 * allows callers to inject arbitrary OData/SQL boolean operators (`or true`, `OR 1=1`) without needing a quote.
 *
 * Returns the distinct offending dimension names found unquoted.
 */
export function FindUnquotedFreetextInterpolations(
    template: string | null | undefined,
    laneKind: ScopeLaneKind,
    freetextDimensionNames: ReadonlySet<string>
): string[] {
    if (!template || laneKind === 'none' || laneKind === 'path' || freetextDimensionNames.size === 0) {
        return [];
    }
    const targetLower = new Set<string>();
    for (const name of freetextDimensionNames) {
        const trimmed = name.trim().toLowerCase();
        if (trimmed) targetLower.add(trimmed);
    }
    if (targetLower.size === 0) {
        return [];
    }

    const offending = new Set<string>();
    let inQuote: string | null = null;
    let i = 0;
    const len = template.length;

    while (i < len) {
        // Skip Nunjucks control tags ({% ... %}) and comments ({# ... #}) without toggling quote state.
        if (template[i] === '{' && i + 1 < len && (template[i + 1] === '%' || template[i + 1] === '#')) {
            const closeMarker = template[i + 1] === '%' ? '%}' : '#}';
            const endIdx = template.indexOf(closeMarker, i + 2);
            if (endIdx === -1) break;
            i = endIdx + 2;
            continue;
        }

        // Handle Nunjucks interpolation {{ ... }}
        if (template[i] === '{' && i + 1 < len && template[i + 1] === '{') {
            const endIdx = template.indexOf('}}', i + 2);
            if (endIdx === -1) break;
            const expr = template.slice(i + 2, endIdx);
            if (inQuote === null) {
                for (const ref of extractSecondaryScopeDimensionRefs(expr)) {
                    if (targetLower.has(ref.toLowerCase())) {
                        offending.add(ref);
                    }
                }
            }
            i = endIdx + 2;
            continue;
        }

        const ch = template[i];
        if (inQuote !== null) {
            if (laneKind === 'json' || laneKind === 'esdsl') {
                if (ch === '\\') {
                    i += 2;
                    continue;
                }
                if (ch === inQuote) {
                    inQuote = null;
                }
            } else if (laneKind === 'sql' || laneKind === 'odata') {
                if (ch === inQuote) {
                    if (i + 1 < len && template[i + 1] === inQuote) {
                        i += 2;
                        continue;
                    }
                    inQuote = null;
                }
            } else if (laneKind === 'filter_by') {
                if (ch === '\\') {
                    i += 2;
                    continue;
                }
                if (ch === inQuote) {
                    inQuote = null;
                }
            }
        } else {
            if ((laneKind === 'sql' || laneKind === 'odata') && ch === "'") {
                inQuote = "'";
            } else if ((laneKind === 'json' || laneKind === 'esdsl') && ch === '"') {
                inQuote = '"';
            } else if (laneKind === 'filter_by' && (ch === '`' || ch === "'" || ch === '"')) {
                inQuote = ch;
            }
        }
        i++;
    }

    return Array.from(offending);
}

/**
 * Throws if `template` interpolates any `freetext` dimension unquoted inside a filter lane (`sql`,
 * `odata`, `json`, `filter_by`, `esdsl`). Callers must fail the search closed.
 */
export function AssertNoUnquotedFreetextInFilterTemplate(
    template: string | null | undefined,
    laneKind: ScopeLaneKind,
    freetextDimensionNames: ReadonlySet<string>
): void {
    const offending = FindUnquotedFreetextInterpolations(template, laneKind, freetextDimensionNames);
    if (offending.length > 0) {
        throw new Error(
            `Refusing unsafe ${laneKind} filter template: freetext dimension(s) [${offending.join(', ')}] ` +
            `are interpolated outside quotes. Use a strict typed valueType (e.g. 'iso-date', 'uuid', 'int', 'enum') ` +
            `or place the interpolation inside a quoted string literal.`
        );
    }
}
