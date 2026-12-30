/**
 * @fileoverview Format import and export tools (`import_diagram`, `export_diagram`)
 * for `DiagramToolLibrary` (§3.1–3.3, §4.2, PR1-S32).
 *
 * - Disables network URL and local filesystem fetching on import.
 * - Refuses server-side PNG rasterization with code `PNG_BROWSER_ONLY`.
 * - Never dumps raw binary blobs into chat results.
 */
import { FileStorageEngine } from '@memberjunction/storage';
import type {
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
    ComputeDiagramRevision,
    CreateDiagramId,
    DiagramIdsEqual,
    DiagramIdMap,
    DiagramIdSet,
    DiffDiagramDocuments,
    NormalizeDiagramDocument,
    SerializeDiagramJson,
    type DiagramDocument,
    type DiagramLayer,
    type DiagramPage,
} from '@memberjunction/diagram-core';
import {
    ExportDiagram,
    ExportDiagramToPdf,
    ImportDiagram,
    type DiagramFormatDiagnostic,
    type DiagramFormatId,
    type DiagramMermaidDialect,
} from '@memberjunction/diagram-core/formats';
import { ValidateDiagramDocumentCards } from './diagram-edit-tools';

export const DIAGRAM_TRANSFER_TOOL_NAMES: ReadonlySet<string> = new Set([
    'import_diagram',
    'export_diagram',
]);

/** Upper bound on inline text returned in `export_diagram` responses (64 KiB) to avoid flooding chat context. */
const MAX_INLINE_EXPORT_TEXT_BYTES = 64 * 1024; // 64 KiB ceiling for inline text export output in agent tool replies (§4.2)

/** Upper bound on inline source text accepted by `import_diagram` (4 MiB) before codec limits apply. */
const MAX_INLINE_IMPORT_SOURCE_CHARS = 4 * 1024 * 1024; // 4M UTF-16 code units ceiling for inline tool input (§3.1, §4.2)

const REMOTE_OR_PATH_PREFIX_RE = /^(?:https?:\/\/|file:\/\/|ftp:\/\/|\/[a-zA-Z0-9._-]|[A-Za-z]:[\\/])/;

/** Returns closed, classified definitions for `import_diagram` and `export_diagram` (§4.2). */
export function GetDiagramTransferToolDefinitions(): ArtifactToolDefinition[] {
    return [
        {
            name: 'export_diagram',
            description:
                'Exports the diagram to a supported vector/structured format (svg, mermaid, drawio, vsdx, lucid, json, pdf). Server-side PNG is refused with PNG_BROWSER_ONLY; use Studio for PNG export.',
            inputSchema: {
                type: 'object',
                properties: {
                    format: {
                        type: 'string',
                        enum: ['svg', 'mermaid', 'drawio', 'vsdx', 'lucid', 'json', 'pdf', 'png'],
                        description: 'Target export format.',
                    },
                    pageIds: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Optional subset of page IDs to export.',
                    },
                    scale: {
                        type: 'number',
                        minimum: 0.25,
                        maximum: 4,
                        description: 'Optional scale hint (for browser exports).',
                    },
                    mermaidDialect: {
                        type: 'string',
                        enum: ['flowchart', 'sequence', 'er', 'class', 'state'],
                        description: 'Optional Mermaid dialect when format="mermaid".',
                    },
                    fileName: { type: 'string', description: 'Optional output file stem.' },
                    strict: { type: 'boolean', description: 'When true, fail on any lossy export diagnostic.' },
                },
                required: ['format'],
                additionalProperties: false,
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'import_diagram',
            description:
                'Imports a diagram from bounded inline text or base64 payload (.vsdx, .drawio, .lucid, Mermaid, SVG, or native JSON) in replace or append-page mode with fidelity diagnostics.',
            inputSchema: {
                type: 'object',
                properties: {
                    expectedRevisionHash: {
                        type: 'string',
                        minLength: 1,
                        description: 'Required revisionHash for optimistic concurrency.',
                    },
                    format: {
                        type: 'string',
                        enum: ['vsdx', 'drawio', 'lucid', 'mermaid', 'svg', 'json'],
                        description: 'Optional explicit format; auto-detected when omitted.',
                    },
                    source: {
                        type: 'string',
                        description: 'Bounded inline UTF-8 text or base64-encoded binary content (URLs and file paths are forbidden).',
                    },
                    sourceEncoding: {
                        type: 'string',
                        enum: ['utf8', 'base64'],
                        description: 'Encoding of source (defaults to "utf8").',
                    },
                    fileName: { type: 'string', description: 'Optional source filename for format sniffing.' },
                    mode: {
                        type: 'string',
                        enum: ['replace', 'append-page'],
                        description: 'Replace entire diagram or append imported pages cleanly (default: "replace").',
                    },
                    acceptLosses: {
                        type: 'boolean',
                        description: 'Set true to confirm lossy replacement when the format adapter reports losses.',
                    },
                },
                required: ['expectedRevisionHash', 'source'],
                additionalProperties: false,
            }, Mutates: true, Permission: 'edit',
        },
    ];
}

function isBinaryFormat(format: string): boolean {
    return format === 'vsdx' || format === 'lucid' || format === 'pdf';
}

function isMultiPageNonPdfFormat(format: DiagramFormatId): boolean {
    return format === 'vsdx' || format === 'drawio' || format === 'lucid' || format === 'json';
}

/**
 * Validates requested `pageIds` against `doc` and returns a normalized subset `DiagramDocument`
 * containing only those pages (preserving requested order) plus any cross-page reference losses.
 */
export function FilterDiagramDocumentPages(
    doc: DiagramDocument,
    requestedPageIds: readonly string[],
): { Document: DiagramDocument; Losses: DiagramFormatDiagnostic[] } {
    const normalized = NormalizeDiagramDocument(doc);
    const allPages = normalized.Pages ?? [];
    const selectedPages: DiagramPage[] = [];
    const seen = new DiagramIdSet();

    for (const rawId of requestedPageIds) {
        const trimmed = rawId.trim();
        if (!trimmed || seen.Has(trimmed)) continue;
        const match = allPages.find((p) => DiagramIdsEqual(p.ID, trimmed));
        if (!match) {
            throw new Error(`Requested page "${trimmed}" was not found in diagram.`);
        }
        seen.Add(match.ID);
        selectedPages.push({ ...match, Order: selectedPages.length });
    }
    if (selectedPages.length === 0) {
        throw new Error('At least one valid pageId is required when pageIds is provided.');
    }

    const losses: DiagramFormatDiagnostic[] = [];
    const layers = (normalized.Layers ?? []).filter((l) => seen.Has(l.PageID));
    const groups = normalized.Groups.filter((g) => seen.Has(g.PageID));
    const nodes = normalized.Nodes
        .filter((n) => seen.Has(n.PageID))
        .map((n) => {
            if (n.Kind === 'page-reference' && n.TargetPageID && !seen.Has(n.TargetPageID)) {
                losses.push({
                    Code: 'EXPORT_PAGE_REFERENCE_OMITTED',
                    Message: `Page-reference node '${n.ID}' targeted excluded page '${n.TargetPageID}' and was flattened to 'process' for subset export.`,
                    PageID: n.PageID,
                    ElementID: n.ID,
                });
                const copy = { ...n, Kind: 'process' as const };
                delete copy.TargetPageID;
                return copy;
            }
            return n;
        });
    const edges = normalized.Edges.filter((e) => seen.Has(e.PageID));
    const annotations = (normalized.Annotations ?? []).filter((a) => seen.Has(a.PageID));

    return {
        Document: NormalizeDiagramDocument({
            ...normalized,
            Pages: selectedPages,
            Layers: layers,
            Groups: groups,
            Nodes: nodes,
            Edges: edges,
            Annotations: annotations,
        }),
        Losses: losses,
    };
}

async function uploadBinaryExportAttachment(params: {
    Bytes: Uint8Array;
    FileName: string;
    MimeType: string;
    Format: string;
    Context?: ArtifactToolExecutionContext;
}): Promise<{ Ok: true; FileID: string } | { Ok: false; ErrorMessage: string }> {
    const provider = params.Context?.provider;
    const contextUser = params.Context?.contextUser;
    if (!provider || !contextUser) {
        return {
            Ok: false,
            ErrorMessage: `Binary ${params.Format.toUpperCase()} export requires an authenticated file storage session (ATTACHMENT_DELIVERY_UNAVAILABLE). Export from MJ Diagrams Studio or configure MJ File Storage.`,
        };
    }
    try {
        await FileStorageEngine.Instance.Config(false, contextUser, provider);
        if (!FileStorageEngine.Instance.HasStorageAccounts) {
            return {
                Ok: false,
                ErrorMessage: `Binary ${params.Format.toUpperCase()} export cannot be delivered because no MJ File Storage account is configured (ATTACHMENT_DELIVERY_UNAVAILABLE). Export from MJ Diagrams Studio.`,
            };
        }
        const uploaded = await FileStorageEngine.Instance.UploadFile({
            content: Buffer.from(params.Bytes),
            fileName: params.FileName,
            mimeType: params.MimeType,
            contextUser,
            provider,
        });
        if (!uploaded?.FileID) {
            return {
                Ok: false,
                ErrorMessage: `Binary ${params.Format.toUpperCase()} export upload did not return a FileID (ATTACHMENT_DELIVERY_UNAVAILABLE).`,
            };
        }
        return { Ok: true, FileID: uploaded.FileID };
    } catch (err) {
        return {
            Ok: false,
            ErrorMessage: `Binary ${params.Format.toUpperCase()} attachment upload failed (ATTACHMENT_DELIVERY_UNAVAILABLE): ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}

/** Executes `export_diagram` without mutating the artifact (§3.3, §4.2). */
export async function ExecuteDiagramExportTool(
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext,
): Promise<ArtifactToolResult> {
    const format = typeof input.format === 'string' ? input.format.trim().toLowerCase() : '';
    if (!format) {
        return { success: false, data: null, errorMessage: 'export_diagram requires format.' };
    }

    if (format === 'png') {
        return {
            success: false,
            data: { code: 'PNG_BROWSER_ONLY', format: 'png' },
            errorMessage:
                'PNG export is browser-only (PNG_BROWSER_ONLY). Open the diagram in MJ Diagrams Studio to export a PNG.',
        };
    }

    const pageIds = Array.isArray(input.pageIds)
        ? input.pageIds.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
        : undefined;
    const fileNameStem = typeof input.fileName === 'string' && input.fileName.trim() ? input.fileName.trim() : undefined;

    try {
        if (format === 'pdf') {
            if (pageIds && pageIds.length > 0) {
                FilterDiagramDocumentPages(doc, pageIds);
            }
            const pdf = ExportDiagramToPdf(doc, {
                PageIDs: pageIds && pageIds.length > 0 ? pageIds : undefined,
                Title: fileNameStem ?? doc.Title,
            });
            const stem = (fileNameStem ?? doc.Title ?? 'diagram').replace(/[^a-zA-Z0-9._-]+/g, '-');
            const fileName = `${stem}.pdf`;
            const uploaded = await uploadBinaryExportAttachment({
                Bytes: pdf.Bytes,
                FileName: fileName,
                MimeType: 'application/pdf',
                Format: 'pdf',
                Context: context,
            });
            if (uploaded.Ok === false) {
                return {
                    success: false,
                    data: {
                        code: 'ATTACHMENT_DELIVERY_UNAVAILABLE',
                        format: 'pdf',
                        fileName,
                        mimeType: 'application/pdf',
                        sizeBytes: pdf.Bytes.byteLength,
                        pageCount: pdf.PageCount,
                        warnings: pdf.Warnings,
                        losses: [],
                    },
                    errorMessage: uploaded.ErrorMessage,
                };
            }
            return {
                success: true,
                data: {
                    format: 'pdf',
                    fileName,
                    mimeType: 'application/pdf',
                    sizeBytes: pdf.Bytes.byteLength,
                    fileId: uploaded.FileID,
                    pageCount: pdf.PageCount,
                    fontSubstitutions: pdf.FontSubstitutions,
                    warnings: pdf.Warnings,
                    losses: [],
                },
            };
        }

        if (format !== 'svg' && format !== 'mermaid' && format !== 'drawio' && format !== 'vsdx' && format !== 'lucid' && format !== 'json') {
            return {
                success: false,
                data: { code: 'UNSUPPORTED_EXPORT_FORMAT', format },
                errorMessage: `Unsupported export format "${format}".`,
            };
        }

        let targetDoc = doc;
        let subsetLosses: DiagramFormatDiagnostic[] = [];
        let singlePageId: string | undefined;

        if (pageIds && pageIds.length > 0) {
            if (isMultiPageNonPdfFormat(format)) {
                const filtered = FilterDiagramDocumentPages(doc, pageIds);
                targetDoc = filtered.Document;
                subsetLosses = filtered.Losses;
            } else {
                const uniqueRequested = new DiagramIdSet();
                const normalized = NormalizeDiagramDocument(doc);
                const allPages = normalized.Pages ?? [];
                const resolvedIds: string[] = [];
                for (const pid of pageIds) {
                    const match = allPages.find((p) => DiagramIdsEqual(p.ID, pid));
                    if (!match) {
                        return {
                            success: false,
                            data: { code: 'PAGE_NOT_FOUND', format, pageId: pid },
                            errorMessage: `Requested page "${pid}" was not found in diagram.`,
                        };
                    }
                    if (!uniqueRequested.Has(match.ID)) {
                        uniqueRequested.Add(match.ID);
                        resolvedIds.push(match.ID);
                    }
                }
                if (resolvedIds.length > 1) {
                    return {
                        success: false,
                        data: { code: 'MULTI_PAGE_NOT_SUPPORTED', format, pageIds: resolvedIds },
                        errorMessage: `Format "${format}" supports only a single page; received ${resolvedIds.length} pageIds (${resolvedIds.join(', ')}). Request a single pageId or use a multi-page format (pdf, vsdx, drawio, lucid, json).`,
                    };
                }
                singlePageId = resolvedIds[0];
            }
        }

        const archive = CreateDiagramArchiveAdapter();
        const dialect =
            typeof input.mermaidDialect === 'string'
                ? (input.mermaidDialect as DiagramMermaidDialect)
                : undefined;

        const exported = ExportDiagram(targetDoc, {
            Format: format,
            PageID: singlePageId,
            MermaidDialect: dialect,
            FileName: fileNameStem,
            Strict: input.strict === true,
            Archive: archive,
        });
        const allLosses = [...subsetLosses, ...exported.Losses];

        if (isBinaryFormat(format)) {
            const uploaded = await uploadBinaryExportAttachment({
                Bytes: exported.Bytes,
                FileName: exported.FileName,
                MimeType: exported.MimeType,
                Format: format,
                Context: context,
            });
            if (uploaded.Ok === false) {
                return {
                    success: false,
                    data: {
                        code: 'ATTACHMENT_DELIVERY_UNAVAILABLE',
                        format: exported.Format,
                        fileName: exported.FileName,
                        mimeType: exported.MimeType,
                        sizeBytes: exported.Bytes.byteLength,
                        warnings: exported.Warnings,
                        losses: allLosses,
                    },
                    errorMessage: uploaded.ErrorMessage,
                };
            }
            return {
                success: true,
                data: {
                    format: exported.Format,
                    fileName: exported.FileName,
                    mimeType: exported.MimeType,
                    sizeBytes: exported.Bytes.byteLength,
                    fileId: uploaded.FileID,
                    warnings: exported.Warnings,
                    losses: allLosses,
                },
            };
        }

        const decoded = archive.DecodeUtf8(exported.Bytes);
        let inlineText: string;
        let truncated = false;
        if (exported.Bytes.byteLength <= MAX_INLINE_EXPORT_TEXT_BYTES) {
            inlineText = decoded;
        } else {
            inlineText = decoded.slice(0, MAX_INLINE_EXPORT_TEXT_BYTES);
            truncated = true;
        }

        return {
            success: true,
            data: {
                format: exported.Format,
                fileName: exported.FileName,
                mimeType: exported.MimeType,
                sizeBytes: exported.Bytes.byteLength,
                warnings: exported.Warnings,
                losses: allLosses,
                text: inlineText,
                truncated,
            },
        };
    } catch (error) {
        return {
            success: false,
            data: { format },
            errorMessage: error instanceof Error ? error.message : `Failed to export diagram as ${format}.`,
        };
    }
}

function appendImportedPages(
    base: DiagramDocument,
    incoming: DiagramDocument,
): { document: DiagramDocument; changedIds: string[]; extraLosses: Array<{ Code: string; Severity: 'warning' | 'error'; Message: string }> } {
    const existingIds = new DiagramIdSet([
        ...(base.Pages ?? []).map((p) => p.ID),
        ...(base.Layers ?? []).map((l) => l.ID),
        ...base.Groups.map((g) => g.ID),
        ...base.Nodes.map((n) => n.ID),
        ...base.Edges.map((e) => e.ID),
        ...(base.Annotations ?? []).map((a) => a.ID),
    ]);
    let seq = 1;
    const alloc = (prefix: string, preferred: string): string => {
        if (!existingIds.Has(preferred)) {
            existingIds.Add(preferred);
            return preferred;
        }
        let next = `${preferred}-${seq++}`;
        while (existingIds.Has(next)) {
            next = `${prefix}-${seq++}`;
        }
        existingIds.Add(next);
        return next;
    };

    // Allocate ALL ID maps upfront so cross-references (including annotation anchors) remap deterministically (F-2)
    const pageMap = new DiagramIdMap<string>();
    const layerMap = new DiagramIdMap<string>();
    const groupMap = new DiagramIdMap<string>();
    const nodeMap = new DiagramIdMap<string>();
    const edgeMap = new DiagramIdMap<string>();
    const annotationMap = new DiagramIdMap<string>();
    const changedIds: string[] = [];

    for (const p of incoming.Pages ?? []) pageMap.Set(p.ID, alloc('page', p.ID));
    for (const l of incoming.Layers ?? []) layerMap.Set(l.ID, alloc('layer', l.ID));
    for (const g of incoming.Groups) groupMap.Set(g.ID, alloc('group', g.ID));
    for (const n of incoming.Nodes) nodeMap.Set(n.ID, alloc('node', n.ID));
    for (const e of incoming.Edges) edgeMap.Set(e.ID, alloc('edge', e.ID));
    for (const a of incoming.Annotations ?? []) annotationMap.Set(a.ID, alloc('ann', a.ID));

    const maxOrder = (base.Pages ?? []).reduce((m, p) => Math.max(m, p.Order), -1);
    const addedPages: DiagramPage[] = (incoming.Pages ?? []).map((p, idx) => {
        const id = pageMap.Get(p.ID)!;
        changedIds.push(id);
        return { ...p, ID: id, Order: maxOrder + 1 + idx };
    });
    if (addedPages.length === 0) {
        const fallbackPageId = alloc('page', 'imported-page');
        addedPages.push({ ID: fallbackPageId, Name: incoming.Title || 'Imported Page', Order: maxOrder + 1 });
        changedIds.push(fallbackPageId);
    }
    const defaultPageId = addedPages[0]!.ID;

    const addedLayers: DiagramLayer[] = (incoming.Layers ?? []).map((l) => {
        const id = layerMap.Get(l.ID)!;
        changedIds.push(id);
        return { ...l, ID: id, PageID: pageMap.Get(l.PageID) ?? defaultPageId };
    });
    const defaultLayerId = addedLayers[0]?.ID ?? (base.Layers?.[0]?.ID ?? 'layer-main');

    const addedGroups = incoming.Groups.map((g) => {
        const id = groupMap.Get(g.ID)!;
        changedIds.push(id);
        return {
            ...g,
            ID: id,
            PageID: g.PageID ? (pageMap.Get(g.PageID) ?? defaultPageId) : defaultPageId,
            LayerID: g.LayerID ? (layerMap.Get(g.LayerID) ?? defaultLayerId) : defaultLayerId,
            ...(g.ParentGroupID ? { ParentGroupID: groupMap.Get(g.ParentGroupID) ?? null } : {}),
        };
    });

    const addedNodes = incoming.Nodes.map((n) => {
        const id = nodeMap.Get(n.ID)!;
        changedIds.push(id);
        return {
            ...n,
            ID: id,
            PageID: n.PageID ? (pageMap.Get(n.PageID) ?? defaultPageId) : defaultPageId,
            LayerID: n.LayerID ? (layerMap.Get(n.LayerID) ?? defaultLayerId) : defaultLayerId,
            ...(n.GroupID ? { GroupID: groupMap.Get(n.GroupID) } : {}),
            ...(n.TargetPageID ? { TargetPageID: pageMap.Get(n.TargetPageID) ?? n.TargetPageID } : {}),
        };
    });

    const addedEdges = incoming.Edges.map((e) => {
        const id = edgeMap.Get(e.ID)!;
        changedIds.push(id);
        return {
            ...e,
            ID: id,
            SourceNodeID: nodeMap.Get(e.SourceNodeID) ?? e.SourceNodeID,
            TargetNodeID: nodeMap.Get(e.TargetNodeID) ?? e.TargetNodeID,
            PageID: e.PageID ? (pageMap.Get(e.PageID) ?? defaultPageId) : defaultPageId,
            LayerID: e.LayerID ? (layerMap.Get(e.LayerID) ?? defaultLayerId) : defaultLayerId,
        };
    });

    const remapAnchor = (anchor: NonNullable<DiagramDocument['Annotations']>[number]['Anchor']): NonNullable<DiagramDocument['Annotations']>[number]['Anchor'] => {
        if (!anchor) return anchor;
        const remappedPageId = anchor.PageID ? (pageMap.Get(anchor.PageID) ?? defaultPageId) : defaultPageId;
        if (anchor.Kind === 'node') {
            return { ...anchor, PageID: remappedPageId, ElementID: nodeMap.Get(anchor.ElementID) ?? anchor.ElementID };
        }
        if (anchor.Kind === 'edge') {
            return { ...anchor, PageID: remappedPageId, ElementID: edgeMap.Get(anchor.ElementID) ?? anchor.ElementID };
        }
        if (anchor.Kind === 'group') {
            return { ...anchor, PageID: remappedPageId, ElementID: groupMap.Get(anchor.ElementID) ?? anchor.ElementID };
        }
        if (anchor.Kind === 'annotation') {
            return { ...anchor, PageID: remappedPageId, ElementID: annotationMap.Get(anchor.ElementID) ?? anchor.ElementID };
        }
        return { ...anchor, PageID: remappedPageId };
    };

    const addedAnnotations = (incoming.Annotations ?? []).map((a) => {
        const id = annotationMap.Get(a.ID)!;
        changedIds.push(id);
        return {
            ...a,
            ID: id,
            PageID: a.PageID ? (pageMap.Get(a.PageID) ?? defaultPageId) : defaultPageId,
            LayerID: a.LayerID ? (layerMap.Get(a.LayerID) ?? defaultLayerId) : defaultLayerId,
            ...(a.Anchor ? { Anchor: remapAnchor(a.Anchor) } : {}),
        };
    });

    const extraLosses: Array<{ Code: string; Severity: 'warning' | 'error'; Message: string }> = [];
    if (incoming.SemanticModel) {
        extraLosses.push({
            Code: 'APPEND_SEMANTIC_MODEL_DROPPED',
            Severity: 'warning',
            Message: `Incoming ${incoming.SemanticModel.Kind} semantic model was not merged into the existing document during append-page import; geometry and visual elements were preserved on the appended page.`,
        });
    }

    const merged = NormalizeDiagramDocument({
        ...base,
        Pages: [...(base.Pages ?? []), ...addedPages],
        Layers: [...(base.Layers ?? []), ...addedLayers],
        Groups: [...base.Groups, ...addedGroups],
        Nodes: [...base.Nodes, ...addedNodes],
        Edges: [...base.Edges, ...addedEdges],
        Annotations: [...(base.Annotations ?? []), ...addedAnnotations],
    });
    return { document: merged, changedIds, extraLosses };
}

export function CollectLockedDiagramIds(doc: DiagramDocument): string[] {
    const lockedIds: string[] = [];
    for (const layer of doc.Layers ?? []) {
        if (layer.Locked) lockedIds.push(layer.ID);
    }
    for (const node of doc.Nodes) {
        if (node.Locked) lockedIds.push(node.ID);
    }
    for (const group of doc.Groups) {
        if (group.Locked) lockedIds.push(group.ID);
    }
    for (const annotation of doc.Annotations ?? []) {
        if (annotation.Locked) lockedIds.push(annotation.ID);
    }
    return lockedIds;
}

/** Executes `import_diagram` securely with bounded inline input, revision guard, card validation, and loss reporting (§3.1, §4.2). */
export async function ExecuteDiagramImportTool(
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    const baseRevisionHash = ComputeDiagramRevision(doc);
    if (context?.isEditor === false) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash, code: 'permission-denied' },
            errorMessage: 'Permission denied: editor access is required to import into a diagram.',
        };
    }

    const expectedRevisionHash =
        typeof input.expectedRevisionHash === 'string' && input.expectedRevisionHash.trim()
            ? input.expectedRevisionHash.trim()
            : '';
    if (!expectedRevisionHash) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash, code: 'missing-revision' },
            errorMessage: 'import_diagram requires expectedRevisionHash.',
        };
    }
    if (expectedRevisionHash !== baseRevisionHash) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash, code: 'stale-revision' },
            errorMessage: `Revision mismatch: expected "${expectedRevisionHash}", current revision is "${baseRevisionHash}".`,
        };
    }

    const source = typeof input.source === 'string' ? input.source : '';
    if (!source.trim()) {
        return { success: false, data: { revisionHash: baseRevisionHash }, errorMessage: 'import_diagram requires non-empty source.' };
    }
    if (source.length > MAX_INLINE_IMPORT_SOURCE_CHARS) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash, code: 'input-too-large' },
            errorMessage: `Import source exceeds maximum inline size (${MAX_INLINE_IMPORT_SOURCE_CHARS} characters).`,
        };
    }
    if (REMOTE_OR_PATH_PREFIX_RE.test(source.trim())) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash, code: 'forbidden-source' },
            errorMessage: 'Network URLs and filesystem paths are disabled for import_diagram. Supply bounded inline text or base64 content.',
        };
    }

    const mode = input.mode === 'append-page' ? 'append-page' : 'replace';
    const format = typeof input.format === 'string' ? (input.format.trim().toLowerCase() as DiagramFormatId) : undefined;
    const fileName = typeof input.fileName === 'string' && input.fileName.trim() ? input.fileName.trim() : undefined;
    const encoding = input.sourceEncoding === 'base64' ? 'base64' : 'utf8';

    try {
        const archive = CreateDiagramArchiveAdapter();
        const payload: string | Uint8Array = encoding === 'base64' ? archive.DecodeBase64(source) : source;
        const imported = ImportDiagram(payload, { Format: format, FileName: fileName, Archive: archive });

        if (mode === 'replace') {
            const lockedIds = CollectLockedDiagramIds(doc);
            if (lockedIds.length > 0) {
                return {
                    success: false,
                    data: {
                        code: 'locked',
                        revisionHash: baseRevisionHash,
                        lockedIds,
                    },
                    errorMessage: `Cannot replace diagram because it contains locked elements (${lockedIds.join(', ')}). Unlock them before replacing or use mode="append-page".`,
                };
            }
        }

        if (mode === 'replace' && imported.Losses.length > 0 && input.acceptLosses !== true) {
            return {
                success: false,
                data: {
                    code: 'lossy-import-unconfirmed',
                    revisionHash: baseRevisionHash,
                    format: imported.Format,
                    warnings: imported.Warnings,
                    losses: imported.Losses,
                },
                errorMessage: 'Lossy replacement requires explicit acceptance (acceptLosses: true).',
            };
        }

        const validatedImportedDoc = await ValidateDiagramDocumentCards(imported.Document, context);

        let nextDoc: DiagramDocument;
        let changedIds: string[];
        let removedIds: string[] = [];
        const appendLosses: Array<{ Code: string; Severity: 'warning' | 'error'; Message: string }> = [];
        if (mode === 'append-page') {
            const appended = appendImportedPages(doc, validatedImportedDoc);
            nextDoc = appended.document;
            changedIds = appended.changedIds;
            appendLosses.push(...appended.extraLosses);
        } else {
            nextDoc = NormalizeDiagramDocument({ ...validatedImportedDoc, ID: doc.ID });
            const diff = DiffDiagramDocuments(doc, nextDoc);
            removedIds = diff.Removed;
            changedIds = [...diff.Added, ...diff.Changed];
        }

        const nextHash = ComputeDiagramRevision(nextDoc);
        return {
            success: true,
            data: {
                updatedContent: SerializeDiagramJson(nextDoc, false),
                revisionHash: nextHash,
                changedIds,
                removedIds,
                format: imported.Format,
                mode,
                warnings: imported.Warnings,
                losses: [...imported.Losses, ...appendLosses],
            },
        };
    } catch (error) {
        return {
            success: false,
            data: { revisionHash: baseRevisionHash },
            errorMessage: error instanceof Error ? error.message : 'Diagram import failed.',
        };
    }
}
