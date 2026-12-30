/**
 * @fileoverview Read-only inspection tools for `DiagramToolLibrary` (§4.2, PR1-S31).
 */
import type {
    ArtifactJsonValue,
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    ComputeDiagramRevision,
    DiagramIdsEqual,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    SerializeDiagramJson,
    ValidateDiagramDocument,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { ExecuteListBrandKitsTool } from './slide-deck-brand-kit-helper';

export const DIAGRAM_READ_TOOL_NAMES: ReadonlySet<string> = new Set([
    'get_diagram_summary',
    'list_elements',
    'get_element',
    'validate_diagram',
    'list_brand_kits',
]);

/** Parses and normalizes a Diagram artifact JSON payload, failing closed on invalid or future schemas. */
export function ParseDiagramDocumentContent(artifactContent: string | Buffer): DiagramDocument {
    const raw = typeof artifactContent === 'string' ? artifactContent : artifactContent.toString('utf-8');
    const parsed = ParseDiagramJson(raw);
    return NormalizeDiagramDocument(parsed);
}

/** Computes the canonical leaf revision hash for a normalized Diagram document. */
export function ComputeDiagramDocumentRevisionHash(docOrContent: DiagramDocument | string): string {
    const doc = typeof docOrContent === 'string' ? ParseDiagramDocumentContent(docOrContent) : docOrContent;
    return ComputeDiagramRevision(doc);
}

/** Serializes a normalized Diagram document to canonical reference-only JSON. */
export function SerializeNormalizedDiagramDocument(doc: DiagramDocument): string {
    return SerializeDiagramJson(NormalizeDiagramDocument(doc), false);
}

/** Returns closed, read-classified tool definitions for Diagram inspection (§4.2). */
export function GetDiagramReadToolDefinitions(): ArtifactToolDefinition[] {
    return [
        {
            name: 'get_diagram_summary',
            description:
                'Returns diagram ID, title, pages, per-kind element counts, and canonical revisionHash. Optionally scoped by pageId and/or layerId.',
            inputSchema: {
                type: 'object',
                properties: {
                    pageId: { type: 'string', description: 'Optional page ID to scope counts.' },
                    layerId: { type: 'string', description: 'Optional layer ID to scope counts.' },
                },
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'list_elements',
            description:
                'Lists diagram elements (nodes, edges, groups, annotations) optionally filtered by pageId, layerId, kinds, groupId, and visibility.',
            inputSchema: {
                type: 'object',
                properties: {
                    pageId: { type: 'string', description: 'Optional page ID filter.' },
                    layerId: { type: 'string', description: 'Optional layer ID filter.' },
                    kinds: {
                        type: 'array',
                        items: { type: 'string', enum: ['node', 'edge', 'group', 'annotation'] },
                        description: 'Optional subset of element kinds to include.',
                    },
                    groupId: { type: 'string', description: 'Optional group ID to filter member elements.' },
                    includeHidden: { type: 'boolean', description: 'When true, includes elements on hidden layers (default false).' },
                },
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'get_element',
            description: 'Returns a single diagram element by kind (node, edge, group, annotation, page, layer) and id, along with revisionHash.',
            inputSchema: {
                type: 'object',
                properties: {
                    kind: {
                        type: 'string',
                        enum: ['node', 'edge', 'group', 'annotation', 'page', 'layer'],
                        description: 'Element kind.',
                    },
                    id: { type: 'string', description: 'Element identifier.' },
                },
                required: ['kind', 'id'],
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'validate_diagram',
            description: 'Validates the diagram structure, ports, groups, layers, pages, and references without mutating content.',
            inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'list_brand_kits',
            description: 'Lists available published MJ: Brand Kits (and optional defaultBrandKitId) for diagram theme styling.',
            inputSchema: {
                type: 'object',
                properties: {
                    brandId: { type: 'string', description: 'Optional MJ: Brands UUID filter.' },
                    companyId: { type: 'string', description: 'Optional Company UUID filter.' },
                    includeInactive: { type: 'boolean', description: 'When true, includes inactive Brand Kits.' },
                },
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
    ];
}

function optionalStr(val: ArtifactJsonValue | undefined): string | undefined {
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function filterByScope<T extends { PageID?: string; LayerID?: string }>(
    items: readonly T[],
    pageId: string | undefined,
    layerId: string | undefined,
    hiddenLayerIds: ReadonlySet<string>,
    includeHidden: boolean
): T[] {
    return items.filter((item) => {
        if (pageId && (!item.PageID || !DiagramIdsEqual(item.PageID, pageId))) return false;
        if (layerId && (!item.LayerID || !DiagramIdsEqual(item.LayerID, layerId))) return false;
        if (!includeHidden && item.LayerID && hiddenLayerIds.has(item.LayerID)) return false;
        return true;
    });
}

function getHiddenLayerIds(doc: DiagramDocument): Set<string> {
    const hidden = new Set<string>();
    for (const layer of doc.Layers ?? []) {
        if (layer.Visible === false) hidden.add(layer.ID);
    }
    return hidden;
}

/** Dispatches a read-only Diagram tool against a normalized `DiagramDocument`. */
export async function ExecuteDiagramReadTool(
    toolName: string,
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    if (toolName === 'list_brand_kits') {
        return ExecuteListBrandKitsTool(input, context);
    }

    const revisionHash = ComputeDiagramRevision(doc);
    const pageId = optionalStr(input.pageId);
    const layerId = optionalStr(input.layerId);
    const hiddenLayers = getHiddenLayerIds(doc);

    switch (toolName) {
        case 'get_diagram_summary': {
            const nodes = filterByScope(doc.Nodes, pageId, layerId, hiddenLayers, true);
            const edges = filterByScope(doc.Edges, pageId, layerId, hiddenLayers, true);
            const groups = filterByScope(doc.Groups, pageId, layerId, hiddenLayers, true);
            const annotations = filterByScope(doc.Annotations ?? [], pageId, layerId, hiddenLayers, true);
            const pages = (doc.Pages ?? []).map((p) => ({
                id: p.ID,
                name: p.Name,
                order: p.Order,
                layerCount: (doc.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, p.ID)).length,
            }));
            return {
                success: true,
                data: {
                    id: doc.ID,
                    title: doc.Title,
                    description: doc.Description ?? null,
                    direction: doc.Direction,
                    defaultRouting: doc.DefaultRouting,
                    pages,
                    counts: {
                        nodes: nodes.length,
                        edges: edges.length,
                        groups: groups.length,
                        annotations: annotations.length,
                        pages: pages.length,
                        layers: (doc.Layers ?? []).length,
                    },
                    revisionHash,
                },
            };
        }

        case 'list_elements': {
            const includeHidden = input.includeHidden === true;
            const groupId = optionalStr(input.groupId);
            const requestedKinds = Array.isArray(input.kinds)
                ? new Set(input.kinds.filter((k): k is string => typeof k === 'string'))
                : null;
            const want = (kind: string): boolean => !requestedKinds || requestedKinds.has(kind);

            const nodes = want('node')
                ? filterByScope(doc.Nodes, pageId, layerId, hiddenLayers, includeHidden).filter((n) =>
                      groupId ? Boolean(n.GroupID && DiagramIdsEqual(n.GroupID, groupId)) : true
                  )
                : [];
            const edges = want('edge')
                ? filterByScope(doc.Edges, pageId, layerId, hiddenLayers, includeHidden)
                : [];
            const groups = want('group')
                ? filterByScope(doc.Groups, pageId, layerId, hiddenLayers, includeHidden).filter((g) =>
                      groupId ? Boolean(g.ParentGroupID && DiagramIdsEqual(g.ParentGroupID, groupId)) : true
                  )
                : [];
            const annotations = want('annotation')
                ? filterByScope(doc.Annotations ?? [], pageId, layerId, hiddenLayers, includeHidden)
                : [];

            return {
                success: true,
                data: {
                    nodes,
                    edges,
                    groups,
                    annotations,
                    revisionHash,
                },
            };
        }

        case 'get_element': {
            const kind = optionalStr(input.kind);
            const id = optionalStr(input.id);
            if (!kind || !id) {
                return { success: false, data: null, errorMessage: 'get_element requires non-empty kind and id.' };
            }
            let found: object | undefined;
            if (kind === 'node') found = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, id));
            else if (kind === 'edge') found = doc.Edges.find((e) => DiagramIdsEqual(e.ID, id));
            else if (kind === 'group') found = doc.Groups.find((g) => DiagramIdsEqual(g.ID, id));
            else if (kind === 'annotation') found = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, id));
            else if (kind === 'page') found = (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, id));
            else if (kind === 'layer') found = (doc.Layers ?? []).find((l) => DiagramIdsEqual(l.ID, id));
            else {
                return { success: false, data: null, errorMessage: `Unsupported element kind "${kind}".` };
            }
            if (!found) {
                return { success: false, data: null, errorMessage: `${kind} "${id}" not found.` };
            }
            return {
                success: true,
                data: { kind, element: found, revisionHash },
            };
        }

        case 'validate_diagram': {
            const issues = ValidateDiagramDocument(doc);
            const valid = !issues.some((issue) => issue.Severity === 'error');
            return {
                success: true,
                data: {
                    valid,
                    issues,
                    revisionHash,
                },
            };
        }

        default:
            return { success: false, data: null, errorMessage: `Unknown diagram read tool "${toolName}".` };
    }
}
