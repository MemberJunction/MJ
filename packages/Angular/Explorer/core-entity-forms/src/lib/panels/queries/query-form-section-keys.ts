/** Canonical `BaseFormPanel` section & contribution keys for the `MJ: Queries` entity form. */
export const QUERY_SECTION_KEYS = {
  Hero: 'queries:hero',
  PreviewStudio: 'queries:previewStudio',
  SqlStudio: 'queries:sqlStudio',
} as const;

/** Parsed `{{query:"..."}}` composition reference extracted from a query's SQL text. */
export interface ParsedQueryCompositionReference {
  readonly FullPath: string;
  readonly QueryName: string;
  readonly CategoryPath: string;
}

const COMPOSITION_TOKEN_REGEX = /\{\{\s*query\s*:\s*"([^"]+)"(?:\([^)]*\))?\s*\}\}/gi;

/**
 * Extracts unique `{{query:"Category/QueryName"}}` composition references from SQL text,
 * preserving first-appearance order.
 */
export function ExtractQueryCompositionReferences(
  sql: string | null | undefined,
): ParsedQueryCompositionReference[] {
  if (!sql) {
    return [];
  }
  const seen = new Set<string>();
  const results: ParsedQueryCompositionReference[] = [];
  COMPOSITION_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = COMPOSITION_TOKEN_REGEX.exec(sql);
  while (match !== null) {
    const rawPath = match[1]?.trim() ?? '';
    const key = rawPath.toLowerCase();
    if (rawPath && !seen.has(key)) {
      seen.add(key);
      const lastSlash = rawPath.lastIndexOf('/');
      const queryName = lastSlash >= 0 ? rawPath.slice(lastSlash + 1).trim() : rawPath;
      const categoryPath = lastSlash >= 0 ? rawPath.slice(0, lastSlash).trim() : '';
      results.push({ FullPath: rawPath, QueryName: queryName, CategoryPath: categoryPath });
    }
    match = COMPOSITION_TOKEN_REGEX.exec(sql);
  }
  return results;
}
