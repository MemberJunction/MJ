/**
 * Pure L0 deterministic graph repair & materialization (`§2.4.2`) for `@memberjunction/diagram-core`.
 * Never mutates raw input rows; rejects malformed, future-version, unsafe-key, or over-budget inputs outright.
 */
import {
    CanonicalDiagramKey, CopyDiagramData, DiagramIdMap, DiagramIdSet,
    DiagramIdsEqual, FailDiagramValidation, UpgradeImplicitPlacement,
} from './ids.js';
import { CompareDiagramOrder, EditableDiagramLayers, NormalizeDiagramDocument } from './model-validation.js';
import { GetEffectiveNodePorts } from './routing.js';
import type {
    DiagramDocument, DiagramEdge, DiagramGroup, DiagramLayer,
    DiagramNode, DiagramPage, DiagramPlacement, DiagramSemanticModel,
} from './types.js';

export type DiagramRepairCode =
    | 'synthesized-page' | 'synthesized-layer' | 'suppressed-orphan-layer' | 'rebound-placement'
    | 'lifted-from-missing-group' | 'detached-mismatched-group' | 'broke-group-cycle'
    | 'suppressed-orphan-edge' | 'suppressed-cross-page-edge' | 'detached-missing-port'
    | 'detached-missing-anchor' | 'repaired-page-reference' | 'repaired-card-mismatch' | 'pruned-semantic-reference';

export interface DiagramRepairDiagnostic {
    Code: DiagramRepairCode; Severity: 'warning'; ElementID?: string; TargetID?: string; Message: string;
}
export interface MaterializeDiagramOptions { MaxTokens?: number; }
export interface MaterializedDiagramResult {
    Document: DiagramDocument; Diagnostics: DiagramRepairDiagnostic[];
    Repaired: boolean; Suppressed: { LayerIDs: string[]; EdgeIDs: string[] };
}

interface RepairCtx {
    diagnostics: DiagramRepairDiagnostic[]; suppressedLayers: string[]; suppressedEdges: string[];
    pages: DiagramIdMap<DiagramPage>; layers: DiagramIdMap<DiagramLayer>; defaults: DiagramIdMap<string>;
    fallbackPage: string; fallbackLayer: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const warn = (list: DiagramRepairDiagnostic[], Code: DiagramRepairCode, Message: string, ElementID?: string, TargetID?: string) =>
    list.push({ Code, Severity: 'warning', ElementID, TargetID, Message });

function assertItems(items: unknown, path: string): void {
    if (!Array.isArray(items)) FailDiagramValidation(path, 'expected array');
    for (let i = 0; i < items.length; i++) {
        if (!isRecord(items[i]) || typeof items[i]!.ID !== 'string' || !items[i]!.ID.trim()) {
            FailDiagramValidation(`${path}[${i}].ID`, 'invalid identifier');
        }
    }
}

function freshId(prefix: string, used: DiagramIdSet): string {
    let id = prefix;
    let n = 0;
    while (used.Has(id)) id = `${prefix}-${++n}`;
    used.Add(id);
    return id;
}

function repairPagesAndLayers(doc: DiagramDocument): RepairCtx {
    const diagnostics: DiagramRepairDiagnostic[] = [];
    const suppressedLayers: string[] = [];
    const portIds = doc.Nodes.flatMap((n) =>
        Array.isArray(n.Ports) ? n.Ports.map((p) => (isRecord(p) && typeof p.ID === 'string' ? p.ID : '')) : [],
    );
    const used = new DiagramIdSet([
        doc.ID, ...doc.Nodes.map((n) => n.ID), ...doc.Edges.map((e) => e.ID), ...doc.Groups.map((g) => g.ID),
        ...(doc.Annotations ?? []).map((a) => a.ID), ...(doc.Pages ?? []).map((p) => p.ID), ...(doc.Layers ?? []).map((l) => l.ID),
        ...portIds,
    ]);
    doc.Pages = (doc.Pages ?? []).slice().sort(CompareDiagramOrder);
    if (!doc.Pages.length) {
        const page: DiagramPage = { ID: freshId('page', used), Name: 'Page 1', Order: 0 };
        doc.Pages.push(page);
        warn(diagnostics, 'synthesized-page', `Synthesized missing page "${page.ID}"`, page.ID);
    }
    const pages = new DiagramIdMap<DiagramPage>();
    for (const p of doc.Pages) pages.Set(p.ID, p);
    const keptLayers: DiagramLayer[] = [];
    for (const l of (doc.Layers ?? []).slice().sort(CompareDiagramOrder)) {
        if (!pages.Has(l.PageID)) {
            suppressedLayers.push(l.ID);
            warn(diagnostics, 'suppressed-orphan-layer', `Suppressed orphan layer "${l.ID}"`, l.ID, l.PageID);
        } else keptLayers.push(l);
    }
    const hasLayer = new DiagramIdSet(keptLayers.map((l) => l.PageID));
    for (const p of doc.Pages) {
        if (hasLayer.Has(p.ID)) continue;
        const l: DiagramLayer = { ID: freshId('layer', used), PageID: p.ID, Name: 'Layer 1', Order: 0, Visible: true, Locked: false };
        keptLayers.push(l);
        warn(diagnostics, 'synthesized-layer', `Synthesized default layer "${l.ID}"`, l.ID, p.ID);
    }
    doc.Layers = keptLayers.sort(CompareDiagramOrder);
    const layers = new DiagramIdMap<DiagramLayer>();
    const editable = EditableDiagramLayers(doc);
    const defaults = new DiagramIdMap<string>();
    for (const l of doc.Layers) {
        layers.Set(l.ID, l);
        const cur = defaults.Get(l.PageID);
        if (!cur || (!editable.Has(cur) && editable.Has(l.ID))) defaults.Set(l.PageID, l.ID);
    }
    const fallbackPage = doc.Pages[0]!.ID;
    return {
        diagnostics, suppressedLayers, suppressedEdges: [], pages, layers, defaults,
        fallbackPage, fallbackLayer: defaults.Get(fallbackPage)!,
    };
}

function repairPlacement(item: { ID: string } & Partial<DiagramPlacement>, ctx: RepairCtx, src?: Partial<DiagramPlacement>): void {
    const validPage = item.PageID !== undefined && ctx.pages.Has(item.PageID);
    const layer = item.LayerID !== undefined ? ctx.layers.Get(item.LayerID) : undefined;
    if (validPage && layer && DiagramIdsEqual(layer.PageID, item.PageID)) return;
    if (item.PageID === undefined && layer) { item.PageID = layer.PageID; return; }
    if (validPage && item.LayerID === undefined) {
        const inherit = src?.LayerID && DiagramIdsEqual(item.PageID, src.PageID) && ctx.layers.Has(src.LayerID);
        item.LayerID = inherit ? src.LayerID! : ctx.defaults.Get(item.PageID)!;
        return;
    }
    const hadInvalid = item.PageID !== undefined || item.LayerID !== undefined;
    const oldTarget = !validPage ? item.PageID : item.LayerID;
    if (validPage) item.LayerID = ctx.defaults.Get(item.PageID)!;
    else if (layer) item.PageID = layer.PageID;
    else if (!hadInvalid && src?.PageID && src.LayerID && ctx.pages.Has(src.PageID) && ctx.layers.Has(src.LayerID)) {
        item.PageID = src.PageID;
        item.LayerID = src.LayerID;
    } else {
        item.PageID = ctx.fallbackPage;
        item.LayerID = ctx.fallbackLayer;
    }
    if (hadInvalid) warn(ctx.diagnostics, 'rebound-placement', `Rebound "${item.ID}" to "${item.PageID}/${item.LayerID}"`, item.ID, oldTarget);
}

/** Breaks each directed cycle in a functional parent map at the greatest canonical key (ordinal `>`). */
function breakParentCycles(parentOf: ReadonlyMap<string, string>): Array<{ VictimKey: string; OldParentKey: string }> {
    const live = new Map(parentOf);
    const resolved = new Set<string>();
    const broken: Array<{ VictimKey: string; OldParentKey: string }> = [];
    for (const start of [...parentOf.keys()].sort(ordinal)) {
        if (resolved.has(start)) continue;
        const path: string[] = [];
        const seenAt = new Map<string, number>();
        for (let cur: string | undefined = start; cur !== undefined && !resolved.has(cur); cur = live.get(cur)) {
            const loopAt = seenAt.get(cur);
            if (loopAt !== undefined) {
                const victim = path.slice(loopAt).reduce((max, k) => (k > max ? k : max));
                broken.push({ VictimKey: victim, OldParentKey: live.get(victim)! });
                live.delete(victim);
                break;
            }
            seenAt.set(cur, path.length);
            path.push(cur);
        }
        for (const key of path) resolved.add(key);
    }
    return broken.sort((a, b) => ordinal(a.VictimKey, b.VictimKey));
}

function checkGroupLink(
    item: { ID: string; LayerID?: string },
    parentID: string | null | undefined,
    groups: DiagramIdMap<DiagramGroup>,
    ctx: RepairCtx,
    clear: () => void,
): DiagramGroup | undefined {
    if (!parentID) return undefined;
    const parent = groups.Get(parentID);
    if (parent && DiagramIdsEqual(parent.LayerID, item.LayerID)) return parent;
    clear();
    const code = parent ? 'detached-mismatched-group' : 'lifted-from-missing-group';
    warn(ctx.diagnostics, code, `Lifted "${item.ID}" from "${parentID}"`, item.ID, parentID);
    return undefined;
}

function deleteLegacyValues(items: unknown, fields: ReadonlyArray<[string, null | '']>): void {
    if (!Array.isArray(items)) return;
    for (const item of items) {
        if (!isRecord(item)) continue;
        for (const [key, target] of fields) {
            if (item[key] === target) delete item[key];
        }
    }
}

function projectLegacyFields(doc: DiagramDocument): void {
    const rec = doc as unknown as Record<string, unknown>;
    if (rec.Groups === null) delete rec.Groups;
    deleteLegacyValues(rec.Nodes, [['Ports', null], ['GroupID', '']]);
    deleteLegacyValues(rec.Groups, [['ParentGroupID', '']]);
    deleteLegacyValues(rec.Edges, [['SourcePortID', ''], ['TargetPortID', '']]);
}

/** Encodes legacy v1 array paint order into explicit ZIndex before canonical sorting (`model-validation.ts` parity). */
function preserveLegacyPaintOrder(doc: DiagramDocument): void {
    const categories = ['Groups', 'Edges', 'Nodes', 'Annotations'] as const;
    type PaintEntry = { item: { ID: string } & Partial<DiagramPlacement>; rank: number; z: number };
    const layers = new DiagramIdMap<PaintEntry[]>();
    for (const [rank, key] of categories.entries()) {
        for (const item of doc[key] ?? []) {
            const layer = item.LayerID!;
            const entries = layers.Get(layer) ?? [];
            const z = typeof item.ZIndex === 'number' && Number.isFinite(item.ZIndex) ? item.ZIndex : 0;
            entries.push({ item, rank, z });
            layers.Set(layer, entries);
        }
    }
    for (const entries of layers.Values()) {
        entries.sort((a, b) => a.rank - b.rank || a.z - b.z);
        let last: PaintEntry | undefined;
        let floor = -Infinity;
        for (const entry of entries) {
            const inverted = last && (last.rank > entry.rank ||
                (last.rank === entry.rank && CanonicalDiagramKey(last.item.ID) > CanonicalDiagramKey(entry.item.ID)));
            if (inverted && entry.z <= floor) {
                if (floor + 1 === floor) {
                    entries.forEach(({ item }, index) => { item.ZIndex = index; });
                    break;
                }
                floor++;
            }
            floor = Math.max(floor, entry.z);
            if ((entry.item.ZIndex ?? 0) < floor) entry.item.ZIndex = floor;
            last = entry;
        }
    }
}

function repairGroupsAndNodes(doc: DiagramDocument, ctx: RepairCtx, preserveOrder: boolean) {
    const orderedGroups = preserveOrder ? doc.Groups.slice().sort(CompareDiagramOrder) : doc.Groups;
    const orderedNodes = preserveOrder ? doc.Nodes.slice().sort(CompareDiagramOrder) : doc.Nodes;
    const groups = new DiagramIdMap<DiagramGroup>();
    const byKey = new Map<string, DiagramGroup>();
    const placed = new DiagramIdSet();
    for (const g of orderedGroups) { groups.Set(g.ID, g); byKey.set(CanonicalDiagramKey(g.ID), g); }
    for (const group of orderedGroups) {
        const chain: DiagramGroup[] = [];
        for (let cur: DiagramGroup | undefined = group; cur && !placed.Has(cur.ID); cur = groups.Get(cur.ParentGroupID)) {
            placed.Add(cur.ID);
            chain.push(cur);
        }
        for (const g of chain.reverse()) repairPlacement(g, ctx, groups.Get(g.ParentGroupID));
    }
    const parentOf = new Map<string, string>();
    for (const g of orderedGroups) {
        const parent = checkGroupLink(g, g.ParentGroupID, groups, ctx, () => { g.ParentGroupID = null; });
        if (parent) parentOf.set(CanonicalDiagramKey(g.ID), CanonicalDiagramKey(parent.ID));
    }
    for (const { VictimKey } of breakParentCycles(parentOf)) {
        const g = byKey.get(VictimKey)!;
        const old = g.ParentGroupID!;
        g.ParentGroupID = null;
        warn(ctx.diagnostics, 'broke-group-cycle', `Broke group cycle at greatest canonical key "${g.ID}"`, g.ID, old);
    }
    const nodes = new DiagramIdMap<DiagramNode>();
    for (const n of orderedNodes) {
        repairPlacement(n, ctx, groups.Get(n.GroupID));
        nodes.Set(n.ID, n);
        checkGroupLink(n, n.GroupID, groups, ctx, () => { n.GroupID = null; });
        if (n.Kind === 'page-reference') {
            if (!ctx.pages.Has(n.TargetPageID) || DiagramIdsEqual(n.TargetPageID, n.PageID)) {
                const old = n.TargetPageID;
                n.Kind = 'process';
                delete n.TargetPageID;
                warn(ctx.diagnostics, 'repaired-page-reference', `Repaired broken page-reference "${n.ID}"`, n.ID, old);
            }
        } else if (typeof n.TargetPageID === 'string' && n.TargetPageID.trim()) {
            const old = n.TargetPageID;
            delete n.TargetPageID;
            warn(ctx.diagnostics, 'repaired-page-reference', `Cleared TargetPageID on non-page-reference node "${n.ID}"`, n.ID, old);
        }
        if (n.Kind === 'card' && n.Card === undefined) {
            n.Kind = 'process';
            warn(ctx.diagnostics, 'repaired-card-mismatch', `Downgraded card node "${n.ID}" without Card payload to process`, n.ID);
        }
    }
    return { groups, nodes };
}

function repairEdges(doc: DiagramDocument, nodes: DiagramIdMap<DiagramNode>, ctx: RepairCtx, preserveOrder: boolean): DiagramIdMap<DiagramEdge> {
    const editable = EditableDiagramLayers(doc);
    const ports = new DiagramIdMap<DiagramIdSet>();
    const suppressedSet = new DiagramIdSet();
    const edges = new DiagramIdMap<DiagramEdge>();
    for (const n of doc.Nodes) {
        const ok = n.Ports === undefined || (Array.isArray(n.Ports) && n.Ports.every((p) => isRecord(p) && typeof p.ID === 'string'));
        ports.Set(n.ID, new DiagramIdSet(ok ? GetEffectiveNodePorts({ ID: n.ID, Ports: n.Ports ?? [] }).map((p) => p.ID) : []));
    }
    const orderedEdges = preserveOrder ? doc.Edges.slice().sort(CompareDiagramOrder) : doc.Edges;
    for (const e of orderedEdges) {
        const src = nodes.Get(e.SourceNodeID);
        const tgt = nodes.Get(e.TargetNodeID);
        if (!src || !tgt) {
            ctx.suppressedEdges.push(e.ID);
            suppressedSet.Add(e.ID);
            warn(ctx.diagnostics, 'suppressed-orphan-edge', `Suppressed orphan edge "${e.ID}"`, e.ID, !src ? e.SourceNodeID : e.TargetNodeID);
            continue;
        }
        if (!DiagramIdsEqual(src.PageID, tgt.PageID)) {
            ctx.suppressedEdges.push(e.ID);
            suppressedSet.Add(e.ID);
            warn(ctx.diagnostics, 'suppressed-cross-page-edge', `Suppressed cross-page edge "${e.ID}"`, e.ID);
            continue;
        }
        const page = src.PageID!;
        const curLayer = e.LayerID ? ctx.layers.Get(e.LayerID) : undefined;
        const pageMismatch = !DiagramIdsEqual(e.PageID, page);
        const layerInvalid = !curLayer || !DiagramIdsEqual(curLayer.PageID, page);
        if (pageMismatch || layerInvalid) {
            const explicit = (e.PageID !== undefined && pageMismatch)
                || (e.LayerID !== undefined && layerInvalid);
            if (pageMismatch) e.PageID = page;
            if (layerInvalid) {
                e.LayerID = [src.LayerID, tgt.LayerID].find((l) => l && editable.Has(l)) ?? ctx.defaults.Get(page)!;
            }
            if (explicit) warn(ctx.diagnostics, 'rebound-placement', `Rebound edge "${e.ID}" to "${page}/${e.LayerID}"`, e.ID);
        }
        for (const [field, owner] of [['SourcePortID', src], ['TargetPortID', tgt]] as const) {
            if (e[field] && !ports.Get(owner.ID)?.Has(e[field])) {
                const old = e[field]!;
                delete e[field];
                warn(ctx.diagnostics, 'detached-missing-port', `Detached missing port "${old}"`, e.ID, old);
            }
        }
        edges.Set(e.ID, e);
    }
    doc.Edges = doc.Edges.filter((e) => !suppressedSet.Has(e.ID));
    return edges;
}

function repairAnnotations(
    doc: DiagramDocument,
    nodes: DiagramIdMap<DiagramNode>,
    edges: DiagramIdMap<DiagramEdge>,
    groups: DiagramIdMap<DiagramGroup>,
    ctx: RepairCtx,
    preserveOrder: boolean,
): void {
    const orderedNotes = preserveOrder ? (doc.Annotations ?? []).slice().sort(CompareDiagramOrder) : (doc.Annotations ?? []);
    const notes = new DiagramIdMap<NonNullable<DiagramDocument['Annotations']>[number]>();
    for (const a of orderedNotes) { repairPlacement(a, ctx); notes.Set(a.ID, a); }
    const targets = { node: nodes, edge: edges, group: groups, annotation: notes };
    for (const a of orderedNotes) {
        if (a.Kind !== 'callout' && isRecord(a.Card) && (a.Card.Kind === 'EntityView' || a.Card.Kind === 'SavedQuery' || a.Card.Kind === 'Artifact')) {
            delete a.Card;
            warn(ctx.diagnostics, 'repaired-card-mismatch', `Cleared Card payload on non-callout annotation "${a.ID}"`, a.ID);
        }
        if (!a.Anchor || !isRecord(a.Anchor)) continue;
        if (a.Anchor.Kind === 'canvas') {
            if (typeof a.Anchor.PageID !== 'string') continue;
            if (!DiagramIdsEqual(a.Anchor.PageID, a.PageID)) {
                const old = a.Anchor.PageID;
                delete a.Anchor;
                warn(ctx.diagnostics, 'detached-missing-anchor', `Detached cross-page canvas anchor`, a.ID, old);
            }
        } else if (a.Anchor.Kind === 'node' || a.Anchor.Kind === 'edge' || a.Anchor.Kind === 'group' || a.Anchor.Kind === 'annotation') {
            if (typeof a.Anchor.ElementID !== 'string' || typeof a.Anchor.PageID !== 'string') continue;
            const t = targets[a.Anchor.Kind].Get(a.Anchor.ElementID);
            if (!t || !DiagramIdsEqual(t.PageID, a.PageID)) {
                const old = a.Anchor.ElementID;
                delete a.Anchor;
                warn(ctx.diagnostics, 'detached-missing-anchor', `Detached missing anchor "${old}"`, a.ID, old);
            } else if (!DiagramIdsEqual(a.Anchor.PageID, a.PageID)) {
                const oldPage = a.Anchor.PageID;
                a.Anchor.PageID = a.PageID!;
                warn(ctx.diagnostics, 'rebound-placement', `Rebound anchor on "${a.ID}" to page "${a.PageID}"`, a.ID, oldPage);
            }
        }
    }
}

/** Prunes dangling references and breaks composite state cycles in a semantic model in place. */
export function PruneDiagramSemanticModel(
    model: DiagramSemanticModel | undefined,
    allowed: {
        Nodes: { Has(id: string): boolean }; Edges: { Has(id: string): boolean };
        Groups: { Has(id: string): boolean }; Annotations: { Has(id: string): boolean };
    },
    onPruned?: (elementID: string, targetID?: string, reason?: string) => void,
): void {
    if (!model || !isRecord(model)) return;
    const pruneMap = (map: unknown, set: { Has(id: string): boolean }) => {
        if (!isRecord(map)) return;
        for (const k of Object.keys(map).sort(ordinal)) {
            if (k !== CanonicalDiagramKey(k) || !set.Has(k)) { delete map[k]; onPruned?.(k, undefined, `Pruned "${k}"`); }
        }
    };
    if (model.Kind === 'er') pruneMap(model.Entities, allowed.Nodes);
    else if (model.Kind === 'class') { pruneMap(model.Classes, allowed.Nodes); pruneMap(model.Relationships, allowed.Edges); }
    else if (model.Kind === 'flowchart') pruneMap(model.Directions, allowed.Groups);
    else if (model.Kind === 'sequence' && Array.isArray(model.Participants) && Array.isArray(model.Events)) {
        const seen = new DiagramIdSet();
        model.Participants = model.Participants.filter((id) => {
            if (typeof id === 'string' && allowed.Nodes.Has(id) && !seen.Has(id)) { seen.Add(id); return true; }
            onPruned?.(String(id), undefined, `Pruned participant "${String(id)}"`);
            return false;
        });
        model.Events = model.Events.filter((ev) => {
            if (isRecord(ev) && 'EdgeID' in ev) {
                if (typeof ev.EdgeID === 'string' && allowed.Edges.Has(ev.EdgeID)) return true;
                onPruned?.(String(ev.EdgeID));
                return false;
            }
            if (isRecord(ev) && 'AnnotationID' in ev) {
                if (typeof ev.AnnotationID === 'string' && allowed.Annotations.Has(ev.AnnotationID)) return true;
                onPruned?.(String(ev.AnnotationID));
                return false;
            }
            return true;
        });
    } else if (model.Kind === 'state' && isRecord(model.States) && Array.isArray(model.Transitions)) {
        pruneMap(model.States, allowed.Nodes);
        const parentOf = new Map<string, string>();
        for (const k of Object.keys(model.States).sort(ordinal)) {
            const st = model.States[k];
            if (!isRecord(st) || !st.ParentID) continue;
            const pKey = CanonicalDiagramKey(String(st.ParentID));
            if (model.States[pKey]?.Kind !== 'composite') { const old = String(st.ParentID); delete st.ParentID; onPruned?.(k, old); }
            else parentOf.set(k, pKey);
        }
        for (const { VictimKey, OldParentKey } of breakParentCycles(parentOf)) {
            delete model.States[VictimKey]!.ParentID;
            onPruned?.(VictimKey, OldParentKey);
        }
        model.Transitions = model.Transitions.filter((id) =>
            typeof id === 'string' && allowed.Edges.Has(id) ? true : (onPruned?.(String(id)), false),
        );
    }
}

/** Pure deterministic graph repair for concurrent deletes and moves (`§2.4.2`). */
export function MaterializeDiagram(input: DiagramDocument, options?: MaterializeDiagramOptions): MaterializedDiagramResult {
    if (!isRecord(input)) FailDiagramValidation('$', 'expected diagram object');
    const doc = CopyDiagramData(input, false, options?.MaxTokens) as DiagramDocument;
    const legacy = doc.SchemaVersion === undefined || doc.SchemaVersion === 1;
    if (typeof doc.ID !== 'string' || !doc.ID.trim()) FailDiagramValidation('$.ID', 'invalid identifier');
    if (legacy) projectLegacyFields(doc);
    assertItems(doc.Nodes, '$.Nodes');
    for (let i = 0; i < doc.Nodes.length; i++) {
        const ports = doc.Nodes[i]!.Ports;
        if (ports !== undefined && !Array.isArray(ports)) FailDiagramValidation(`$.Nodes[${i}].Ports`, 'expected array');
    }
    assertItems(doc.Edges, '$.Edges');
    doc.Groups = doc.Groups === undefined ? [] : (assertItems(doc.Groups, '$.Groups'), doc.Groups);
    if (doc.Annotations !== undefined) assertItems(doc.Annotations, '$.Annotations');
    if (doc.Pages !== undefined) assertItems(doc.Pages, '$.Pages');
    if (doc.Layers !== undefined) assertItems(doc.Layers, '$.Layers');
    if (legacy) UpgradeImplicitPlacement(doc);
    const ctx = repairPagesAndLayers(doc);
    if (!legacy) {
        doc.Groups.sort(CompareDiagramOrder);
        doc.Nodes.sort(CompareDiagramOrder);
        doc.Edges.sort(CompareDiagramOrder);
        doc.Annotations?.sort(CompareDiagramOrder);
    }
    const { groups, nodes } = repairGroupsAndNodes(doc, ctx, legacy);
    const edges = repairEdges(doc, nodes, ctx, legacy);
    repairAnnotations(doc, nodes, edges, groups, ctx, legacy);
    if (legacy) {
        preserveLegacyPaintOrder(doc);
        doc.Groups.sort(CompareDiagramOrder);
        doc.Nodes.sort(CompareDiagramOrder);
        doc.Edges.sort(CompareDiagramOrder);
        doc.Annotations?.sort(CompareDiagramOrder);
    }
    PruneDiagramSemanticModel(
        doc.SemanticModel,
        { Nodes: nodes, Edges: edges, Groups: groups, Annotations: new DiagramIdSet((doc.Annotations ?? []).map((a) => a.ID)) },
        (id, target, msg) => warn(ctx.diagnostics, 'pruned-semantic-reference', msg ?? `Pruned "${id}"`, id, target),
    );
    return {
        Document: NormalizeDiagramDocument(doc, { wire: true, maxTokens: options?.MaxTokens }),
        Diagnostics: ctx.diagnostics,
        Repaired: ctx.diagnostics.length > 0,
        Suppressed: { LayerIDs: ctx.suppressedLayers, EdgeIDs: ctx.suppressedEdges },
    };
}
