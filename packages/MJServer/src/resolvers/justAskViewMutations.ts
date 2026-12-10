import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';

/**
 * Structured view mutations extracted from a natural-language "Just Ask" prompt.
 * Every referenced entity field is validated against the caller's field-level security (FLS)
 * read permissions before being returned.
 */
export interface JustAskViewMutationPlan {
    OrderBy?: string;
    Columns?: string[];
    ViewTypeName?: string;
    GroupByField?: string;
    /** Whether the prompt also contains a filtering condition that requires SQL WHERE generation. */
    HasFilterIntent: boolean;
    /** Prompt text remaining after stripping pure layout/sort/column directives (when filtering is still needed). */
    FilterPrompt: string;
    /** Human-readable explanation of the non-filter view mutations extracted from the prompt. */
    MutationSummary: string;
}

interface ViewTypePattern {
    readonly ViewTypeName: string;
    readonly Pattern: RegExp;
}

const VIEW_TYPE_PATTERNS: readonly ViewTypePattern[] = [
    { ViewTypeName: 'Kanban', Pattern: /\b(?:kanban(?:\s+board|\s+view)?|board\s+view)\b/i },
    { ViewTypeName: 'Pivot', Pattern: /\b(?:pivot(?:\s+table|\s+view)?|crosstab|cross-tab)\b/i },
    { ViewTypeName: 'Chart', Pattern: /\b(?:(?:bar|pie|line|donut|area|column)\s+chart|chart(?:\s+view)?|graph(?:\s+view)?)\b/i },
    { ViewTypeName: 'Calendar', Pattern: /\bcalendar(?:\s+view)?\b/i },
    { ViewTypeName: 'Timeline', Pattern: /\btimeline(?:\s+view)?\b/i },
    { ViewTypeName: 'Cards', Pattern: /\b(?:cards?(?:\s+view)?|tiles?(?:\s+view)?)\b/i },
    { ViewTypeName: 'Grid', Pattern: /\b(?:grid(?:\s+view)?|table(?:\s+view)?)\b/i },
];

const PURE_FILLER_TOKENS = new Set<string>([
    'a', 'an', 'all', 'and', 'as', 'back', 'by', 'change', 'display', 'everything', 'for',
    'from', 'group', 'grouped', 'grouping', 'in', 'into', 'items', 'just', 'list', 'me',
    'mode', 'my', 'of', 'on', 'or', 'please', 'records', 'rows', 'see', 'set', 'show',
    'switch', 'the', 'then', 'this', 'to', 'turn', 'update', 'use', 'using', 'view', 'with',
]);

/** Minimum number of valid entity fields required to treat a generic `with A, B` tail as a column list. */
const MIN_IMPLICIT_COLUMN_MATCHES = 2;

function normalizeFieldLookupKey(raw: string): string {
    return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildDeniedFieldSet(entityInfo: EntityInfo, user: UserInfo): Set<string> {
    const denied = typeof entityInfo.GetDeniedReadFields === 'function'
        ? entityInfo.GetDeniedReadFields(user)
        : new Set<string>();
    const lower = new Set<string>();
    for (const name of denied) {
        lower.add(name.toLowerCase());
    }
    return lower;
}

function findEntityField(entityInfo: EntityInfo, candidate: string): EntityFieldInfo | null {
    const trimmed = candidate.trim().replace(/^["'`[\]]+|["'`[\]]+$/g, '');
    if (!trimmed) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    const compact = normalizeFieldLookupKey(trimmed);

    for (const field of entityInfo.Fields) {
        if (field.Name.toLowerCase() === lower || (field.DisplayName && field.DisplayName.toLowerCase() === lower)) {
            return field;
        }
    }
    if (compact.length >= 2) {
        for (const field of entityInfo.Fields) {
            if (
                normalizeFieldLookupKey(field.Name) === compact ||
                (field.DisplayName && normalizeFieldLookupKey(field.DisplayName) === compact)
            ) {
                return field;
            }
        }
    }
    return null;
}

function assertFieldReadable(field: EntityFieldInfo, entityInfo: EntityInfo, deniedLower: Set<string>): void {
    if (deniedLower.has(field.Name.toLowerCase())) {
        throw new Error(
            `Field-level security denied access to field '${field.Name}' on entity '${entityInfo.Name}'.`
        );
    }
}

function resolveRecencyField(entityInfo: EntityInfo, deniedLower: Set<string>): EntityFieldInfo | null {
    const preferred = ['__mj_UpdatedAt', '__mj_CreatedAt', 'UpdatedAt', 'CreatedAt'];
    for (const name of preferred) {
        const match = entityInfo.Fields.find((f) => f.Name.toLowerCase() === name.toLowerCase());
        if (match && !deniedLower.has(match.Name.toLowerCase())) {
            return match;
        }
    }
    const anyDate = entityInfo.Fields.find(
        (f) => f.TSType === 'Date' && !deniedLower.has(f.Name.toLowerCase())
    );
    return anyDate ?? null;
}

function resolveNameField(entityInfo: EntityInfo, deniedLower: Set<string>): EntityFieldInfo | null {
    const nameField = entityInfo.NameField;
    if (nameField && !deniedLower.has(nameField.Name.toLowerCase())) {
        return nameField;
    }
    const fallback = entityInfo.Fields.find(
        (f) => f.TSType === 'string' && !f.IsPrimaryKey && !deniedLower.has(f.Name.toLowerCase())
    );
    return fallback ?? null;
}

/**
 * Extracts deterministic view-level mutations (view type, group-by field, sort order, and visible columns)
 * from a natural-language "Just Ask" prompt while strictly enforcing Field-Level Security (FLS).
 */
export function ParseJustAskViewMutations(
    prompt: string,
    entityInfo: EntityInfo,
    user: UserInfo
): JustAskViewMutationPlan {
    const deniedLower = buildDeniedFieldSet(entityInfo, user);
    let working = prompt.trim();
    const summaryParts: string[] = [];

    let viewTypeName: string | undefined;
    let groupByField: string | undefined;
    let orderBy: string | undefined;
    let columns: string[] | undefined;

    // 1. Detect view type directive (Kanban, Chart, Pivot, Cards, Calendar, Timeline, Grid)
    for (const entry of VIEW_TYPE_PATTERNS) {
        if (entry.Pattern.test(working)) {
            viewTypeName = entry.ViewTypeName;
            working = working.replace(entry.Pattern, ' ');
            break;
        }
    }

    // 2. Detect explicit column list (`with columns A, B, C` / `columns: A, B` / `with A, B, and C`)
    const explicitColumnsMatch = working.match(
        /\b(?:(?:show|display|include|only)\s+)?(?:with\s+)?columns?\s*(?:of|:)?\s+([a-z0-9_ ,\s&-]+?)(?=\s+\b(?:sort(?:ed)?|order(?:ed)?|group(?:ed)?|where|filter(?:ed)?|as\s+a|in\s+a)\b|$)/i
    );
    if (explicitColumnsMatch) {
        const rawList = explicitColumnsMatch[1];
        const tokens = rawList
            .split(/,|\band\b/i)
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
        const resolvedFields: EntityFieldInfo[] = [];
        for (const token of tokens) {
            const matched = findEntityField(entityInfo, token);
            if (matched) {
                assertFieldReadable(matched, entityInfo, deniedLower);
                if (!resolvedFields.some((f) => f.Name === matched.Name)) {
                    resolvedFields.push(matched);
                }
            }
        }
        if (resolvedFields.length > 0) {
            columns = resolvedFields.map((f) => f.Name);
            working = working.replace(explicitColumnsMatch[0], ' ');
        }
    } else {
        // Implicit `with Name, Status, Type` tail when >=2 comma-separated tokens match real fields
        const implicitColumnsMatch = working.match(
            /\bwith\s+([a-z0-9_ ]+(?:,\s*[a-z0-9_ ]+)+(?:\s*(?:,|and)\s*[a-z0-9_ ]+)?)(?=\s+\b(?:sort(?:ed)?|order(?:ed)?|group(?:ed)?|where)\b|$)/i
        );
        if (implicitColumnsMatch) {
            const tokens = implicitColumnsMatch[1]
                .split(/,|\band\b/i)
                .map((t) => t.trim())
                .filter((t) => t.length > 0);
            const resolvedFields: EntityFieldInfo[] = [];
            for (const token of tokens) {
                const matched = findEntityField(entityInfo, token);
                if (matched) {
                    assertFieldReadable(matched, entityInfo, deniedLower);
                    if (!resolvedFields.some((f) => f.Name === matched.Name)) {
                        resolvedFields.push(matched);
                    }
                }
            }
            if (resolvedFields.length >= MIN_IMPLICIT_COLUMN_MATCHES && resolvedFields.length === tokens.length) {
                columns = resolvedFields.map((f) => f.Name);
                working = working.replace(implicitColumnsMatch[0], ' ');
            }
        }
    }

    // 3. Detect sorting (`sorted by newest`, `order by Name desc`, `alphabetical`)
    working = working.replace(/\s+/g, ' ').trim();
    const sortMatch = working.match(
        /\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+([a-z0-9_ ]+?)(?:\s+(asc(?:ending)?|desc(?:ending)?))?(?=\s+\b(?:with|columns?|group(?:ed)?|where|as|in)\b|,|\s*$)/i
    );
    if (sortMatch) {
        let rawSortTarget = sortMatch[1].trim();
        let rawDirection = sortMatch[2]?.toLowerCase() ?? '';
        // Handle trailing direction token captured inside target when lookahead matched end-of-string
        if (!rawDirection) {
            const trailingDir = rawSortTarget.match(/^(.+?)\s+(asc(?:ending)?|desc(?:ending)?)$/i);
            if (trailingDir) {
                rawSortTarget = trailingDir[1].trim();
                rawDirection = trailingDir[2].toLowerCase();
            }
        }
        const explicitDir = rawDirection.startsWith('desc') ? 'DESC' : rawDirection.startsWith('asc') ? 'ASC' : null;
        const lowerTarget = rawSortTarget.toLowerCase();

        if (/\b(?:newest|latest|most\s+recent|recent)\b/.test(lowerTarget)) {
            const recencyField = resolveRecencyField(entityInfo, deniedLower);
            if (recencyField) {
                orderBy = `${recencyField.Name} ${explicitDir ?? 'DESC'}`;
                working = working.replace(sortMatch[0], ' ');
            }
        } else if (/\b(?:oldest|earliest)\b/.test(lowerTarget)) {
            const recencyField = resolveRecencyField(entityInfo, deniedLower);
            if (recencyField) {
                orderBy = `${recencyField.Name} ${explicitDir ?? 'ASC'}`;
                working = working.replace(sortMatch[0], ' ');
            }
        } else if (/\b(?:alphabetical|a\s*-\s*z|a\s+to\s+z)\b/.test(lowerTarget)) {
            const nameField = resolveNameField(entityInfo, deniedLower);
            if (nameField) {
                orderBy = `${nameField.Name} ${explicitDir ?? 'ASC'}`;
                working = working.replace(sortMatch[0], ' ');
            }
        } else {
            const sortField = findEntityField(entityInfo, rawSortTarget);
            if (sortField) {
                assertFieldReadable(sortField, entityInfo, deniedLower);
                orderBy = `${sortField.Name} ${explicitDir ?? 'ASC'}`;
                working = working.replace(sortMatch[0], ' ');
            }
        }
    } else if (/\b(?:newest\s+first|most\s+recent\s+first)\b/i.test(working)) {
        const recencyField = resolveRecencyField(entityInfo, deniedLower);
        if (recencyField) {
            orderBy = `${recencyField.Name} DESC`;
            working = working.replace(/\b(?:newest\s+first|most\s+recent\s+first)\b/i, ' ');
        }
    } else if (/\boldest\s+first\b/i.test(working)) {
        const recencyField = resolveRecencyField(entityInfo, deniedLower);
        if (recencyField) {
            orderBy = `${recencyField.Name} ASC`;
            working = working.replace(/\boldest\s+first\b/i, ' ');
        }
    }

    // 4. Detect grouping (`grouped by Status`, `group by Category`, or `by Status` when viewType is Kanban/Chart/Pivot)
    const groupPattern = viewTypeName && ['Kanban', 'Chart', 'Pivot'].includes(viewTypeName)
        ? /\b(?:group(?:ed)?\s+)?by\s+([a-z0-9_ ]+?)(?=\s+\b(?:with|columns?|sort(?:ed)?|order(?:ed)?|where|filter(?:ed)?|and)\b|,|$)/i
        : /\bgroup(?:ed)?\s+by\s+([a-z0-9_ ]+?)(?=\s+\b(?:with|columns?|sort(?:ed)?|order(?:ed)?|where|filter(?:ed)?|and)\b|,|$)/i;
    const groupMatch = working.match(groupPattern);
    if (groupMatch) {
        const candidateField = findEntityField(entityInfo, groupMatch[1].trim());
        if (candidateField) {
            assertFieldReadable(candidateField, entityInfo, deniedLower);
            groupByField = candidateField.Name;
            working = working.replace(groupMatch[0], ' ');
        }
    }

    // Build human-readable summary of extracted mutations
    if (viewTypeName) {
        summaryParts.push(`Switched view to ${viewTypeName}`);
    }
    if (groupByField) {
        summaryParts.push(`grouped by ${groupByField}`);
    }
    if (orderBy) {
        summaryParts.push(`sorted by ${orderBy}`);
    }
    if (columns && columns.length > 0) {
        summaryParts.push(`showing columns ${columns.join(', ')}`);
    }

    // Determine if any meaningful filter intent remains in the prompt
    const residualWords = working
        .replace(/[^a-z0-9_<>!=.'"-]+/gi, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 0 && !PURE_FILLER_TOKENS.has(w.toLowerCase()));

    const hasAnyMutation = Boolean(viewTypeName || groupByField || orderBy || (columns && columns.length > 0));
    const hasFilterIntent = !hasAnyMutation || residualWords.length > 0;
    const filterPrompt = hasFilterIntent
        ? (residualWords.length > 0 && hasAnyMutation ? working.replace(/\s+/g, ' ').trim() : prompt.trim())
        : '';

    return {
        ...(orderBy ? { OrderBy: orderBy } : {}),
        ...(columns ? { Columns: columns } : {}),
        ...(viewTypeName ? { ViewTypeName: viewTypeName } : {}),
        ...(groupByField ? { GroupByField: groupByField } : {}),
        HasFilterIntent: hasFilterIntent,
        FilterPrompt: filterPrompt,
        MutationSummary: summaryParts.length > 0 ? `${summaryParts.join('; ')}.` : '',
    };
}
