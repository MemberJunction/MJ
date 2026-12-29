import { LogError } from '@memberjunction/core';

/** Parsed entity and query references from a component `Specification` JSON payload. */
export interface ParsedComponentSpecRefs {
    readonly EntityNames: string[];
    readonly QueryRefs: Array<{ readonly Name: string; readonly CategoryPath?: string }>;
}

/**
 * Parse `entityName` and `dataRequirements.{entities,queries}` from a component's `Specification` JSON.
 * Logs malformed JSON via `LogError` instead of silently swallowing parse errors (Finding 235).
 */
export function ParseComponentSpecificationRefs(
    specRaw: string | null | undefined,
    componentId?: string,
): ParsedComponentSpecRefs {
    const entityNames: string[] = [];
    const queryRefs: Array<{ readonly Name: string; readonly CategoryPath?: string }> = [];
    if (typeof specRaw !== 'string' || specRaw.trim().length === 0) {
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(specRaw);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(
            `ComponentMetadataEdgeProvider: failed parsing Specification JSON` +
                `${componentId ? ` for component '${componentId}'` : ''}: ${msg}`,
        );
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    const spec = parsed as Record<string, unknown>;
    if (typeof spec['entityName'] === 'string' && spec['entityName'].trim().length > 0) {
        entityNames.push(spec['entityName'].trim());
    }
    const dataReq = spec['dataRequirements'];
    if (dataReq && typeof dataReq === 'object' && !Array.isArray(dataReq)) {
        const dr = dataReq as Record<string, unknown>;
        if (Array.isArray(dr['entities'])) {
            for (const entry of dr['entities']) {
                if (typeof entry === 'string' && entry.trim().length > 0) {
                    entityNames.push(entry.trim());
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const obj = entry as Record<string, unknown>;
                    const name = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
                    if (name.length > 0) entityNames.push(name);
                }
            }
        }
        if (Array.isArray(dr['queries'])) {
            for (const entry of dr['queries']) {
                if (typeof entry === 'string' && entry.trim().length > 0) {
                    queryRefs.push({ Name: entry.trim() });
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const obj = entry as Record<string, unknown>;
                    const name =
                        typeof obj['name'] === 'string'
                            ? obj['name'].trim()
                            : typeof obj['queryName'] === 'string'
                              ? obj['queryName'].trim()
                              : '';
                    const cat = typeof obj['categoryPath'] === 'string' ? obj['categoryPath'].trim() : undefined;
                    if (name.length > 0) {
                        queryRefs.push(cat ? { Name: name, CategoryPath: cat } : { Name: name });
                    }
                }
            }
        }
    }
    return { EntityNames: entityNames, QueryRefs: queryRefs };
}
