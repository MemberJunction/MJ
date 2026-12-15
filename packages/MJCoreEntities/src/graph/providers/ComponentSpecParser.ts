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

/** Rich Layer-3 component graph metadata parsed from a Skip/MJ `Specification` JSON payload (Step 7A). */
export interface ParsedComponentSpecDetails extends ParsedComponentSpecRefs {
    readonly ComponentName: string | null;
    readonly DefaultParams: Readonly<Record<string, string | number | boolean | null>>;
    readonly FilterNames: readonly string[];
    readonly KpiLabels: readonly string[];
    readonly OpenRecordBindings: ReadonlyArray<{ readonly EntityName: string; readonly IdExpression: string }>;
    readonly ChildComponentRefs: ReadonlyArray<{ readonly Name: string; readonly Namespace?: string; readonly Registry?: string }>;
}

const EMPTY_DETAILS: ParsedComponentSpecDetails = {
    EntityNames: [],
    QueryRefs: [],
    ComponentName: null,
    DefaultParams: {},
    FilterNames: [],
    KpiLabels: [],
    OpenRecordBindings: [],
    ChildComponentRefs: [],
};

/**
 * Additive Layer-3 parser (Step 7A) extracting `DefaultParams`, `FilterNames`, `KpiLabels`,
 * `OpenRecordBindings`, and `ChildComponentRefs` from a component `Specification` JSON payload
 * while delegating base entity/query refs to {@link ParseComponentSpecificationRefs}.
 */
export function ParseComponentSpecificationDetails(
    specRaw: string | null | undefined,
    componentId?: string,
): ParsedComponentSpecDetails {
    const base = ParseComponentSpecificationRefs(specRaw, componentId);
    if (typeof specRaw !== 'string' || specRaw.trim().length === 0) {
        return EMPTY_DETAILS;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(specRaw);
    } catch {
        return { ...EMPTY_DETAILS, ...base };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ...EMPTY_DETAILS, ...base };
    }

    const spec = parsed as Record<string, unknown>;
    const componentName = typeof spec['name'] === 'string' && spec['name'].trim() ? spec['name'].trim() : null;
    const defaultParams: Record<string, string | number | boolean | null> = {};
    const filterNames = new Set<string>();
    const kpiLabels = new Set<string>();
    const openRecordBindings: Array<{ readonly EntityName: string; readonly IdExpression: string }> = [];
    const childRefs: Array<{ readonly Name: string; readonly Namespace?: string; readonly Registry?: string }> = [];

    // 1. Default params & filters from dataRequirements.queries[].parameters
    const dr = spec['dataRequirements'];
    if (dr && typeof dr === 'object' && !Array.isArray(dr)) {
        const queries = (dr as Record<string, unknown>)['queries'];
        if (Array.isArray(queries)) {
            for (const q of queries) {
                if (!q || typeof q !== 'object') continue;
                const qObj = q as Record<string, unknown>;
                const params = qObj['parameters'];
                if (Array.isArray(params)) {
                    for (const p of params) {
                        if (!p || typeof p !== 'object') continue;
                        const pObj = p as Record<string, unknown>;
                        const pName = typeof pObj['name'] === 'string' ? pObj['name'].trim() : '';
                        if (!pName) continue;
                        filterNames.add(pName);
                        const defVal = pObj['defaultValue'] ?? pObj['sampleValue'];
                        if (typeof defVal === 'string' || typeof defVal === 'number' || typeof defVal === 'boolean') {
                            defaultParams[pName] = defVal;
                        } else if (defVal === null) {
                            defaultParams[pName] = null;
                        }
                    }
                }
            }
        }
    }

    // 2. Explicit filters / properties / KPI declarations if present
    const props = spec['properties'];
    if (Array.isArray(props)) {
        for (const prop of props) {
            if (!prop || typeof prop !== 'object') continue;
            const pObj = prop as Record<string, unknown>;
            const name = typeof pObj['name'] === 'string' ? pObj['name'].trim() : '';
            if (name && /filter|date|year|status|category|region|segment/i.test(name)) {
                filterNames.add(name);
            }
            if (name && pObj['defaultValue'] !== undefined && !(name in defaultParams)) {
                const dv = pObj['defaultValue'];
                if (typeof dv === 'string' || typeof dv === 'number' || typeof dv === 'boolean') {
                    defaultParams[name] = dv;
                } else if (dv === null) {
                    defaultParams[name] = null;
                }
            }
        }
    }

    const kpis = spec['kpiCards'] ?? spec['metrics'];
    if (Array.isArray(kpis)) {
        for (const k of kpis) {
            if (typeof k === 'string' && k.trim()) kpiLabels.add(k.trim());
            else if (k && typeof k === 'object') {
                const lbl = (k as Record<string, unknown>)['label'] ?? (k as Record<string, unknown>)['title'] ?? (k as Record<string, unknown>)['name'];
                if (typeof lbl === 'string' && lbl.trim()) kpiLabels.add(lbl.trim());
            }
        }
    }

    // 3. OpenEntityRecord calls in React component code
    const code = typeof spec['code'] === 'string' ? spec['code'] : '';
    if (code) {
        const openRe = /OpenEntityRecord\s*\(\s*['"]([^'"]+)['"]\s*,\s*([^)]+)\)/g;
        for (const m of code.matchAll(openRe)) {
            openRecordBindings.push({ EntityName: m[1].trim(), IdExpression: m[2].trim() });
        }
    }

    // 4. Child component / registry dependencies
    const deps = spec['dependencies'] ?? spec['components'];
    if (Array.isArray(deps)) {
        for (const d of deps) {
            if (!d || typeof d !== 'object') continue;
            const dObj = d as Record<string, unknown>;
            const name = typeof dObj['name'] === 'string' ? dObj['name'].trim() : '';
            if (!name) continue;
            childRefs.push({
                Name: name,
                ...(typeof dObj['namespace'] === 'string' ? { Namespace: dObj['namespace'].trim() } : {}),
                ...(typeof dObj['registry'] === 'string' ? { Registry: dObj['registry'].trim() } : {}),
            });
        }
    }

    return {
        ...base,
        ComponentName: componentName,
        DefaultParams: defaultParams,
        FilterNames: [...filterNames],
        KpiLabels: [...kpiLabels],
        OpenRecordBindings: openRecordBindings,
        ChildComponentRefs: childRefs,
    };
}
