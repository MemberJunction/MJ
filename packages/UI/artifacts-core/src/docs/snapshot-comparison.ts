import type { BlockRecord, FrozenBlockSnapshot } from './document-blocks.js';
import {
    ValidateProjectedFrozenDiagramScene,
    type ProjectedFrozenDiagramScene,
    type ProjectedFrozenSceneEdge,
    type ProjectedFrozenSceneGroup,
    type ProjectedFrozenSceneNode,
} from '../diagram/project-for-freeze.js';

type SnapshotData = Pick<FrozenBlockSnapshot, 'Rows' | 'Columns' | 'TotalRowCount'>;

export interface SnapshotComparison {
    AddedRows: number;
    RemovedRows: number;
    ModifiedCells: number;
    UnchangedRows: number;
    SampleDiffs: Array<{
        Kind: 'added' | 'removed' | 'modified';
        RowLabel: string;
        Summary: string;
    }>;
    LiveRowCount: number;
    FrozenRowCount: number;
    SchemaChanged: boolean;
    Complete: boolean;
}

/** Keep the inline drift preview short while still counting every change. */
const sampleLimit = 6;

/** Prefer the full primary key. Never overwrite a duplicate or treat an arbitrary first column as a key. */
function keyedRows(rows: BlockRecord[], keys: string[]): Map<string, BlockRecord> | null {
    if (!keys.length) return null;
    const result = new Map<string, BlockRecord>();
    for (const row of rows) {
        const parts = keys.map(key => row[key]);
        if (parts.some(value => value == null)) return null;
        const key = JSON.stringify(parts);
        if (result.has(key)) return null;
        result.set(key, row);
    }
    return result;
}

function positionalRows(rows: BlockRecord[]): Map<string, BlockRecord> {
    return new Map(rows.map((row, index) => [`Row ${index + 1}`, row]));
}

/** Compare hidden navigation fields from both projections, but never let them
 * change the identity of a row with a declared primary key. */
function comparisonFields(frozen: SnapshotData, live: SnapshotData, primaryKeys: readonly string[]) {
    const keys = new Set(primaryKeys);
    const navigation = new Set<string>();
    for (const data of [frozen, live]) {
        for (const column of data.Columns) {
            if (column.IsPrimaryKey) keys.add(column.Name);
            if (column.RecordIDFieldName) navigation.add(column.RecordIDFieldName);
        }
        for (const row of data.Rows) {
            for (const field of Object.keys(row)) {
                if (/^(id|recordid)$/i.test(field)) navigation.add(field);
            }
        }
    }
    return { keys: keys.size ? [...keys] : [...navigation], navigation: [...navigation] };
}

function hasCompleteCoverage(data: SnapshotData, keys: string[], navigation: string[]): boolean {
    return data.Rows.length === data.TotalRowCount && data.Columns.length > 0 &&
        new Set(data.Columns.map(column => column.Name)).size === data.Columns.length &&
        data.Rows.every(row => data.Columns.every(column => Object.hasOwn(row, column.Name)) &&
            navigation.every(field => Object.hasOwn(row, field)) &&
            keys.every(key => Object.hasOwn(row, key) && row[key] != null));
}

/** Compare only the two viewer-projected datasets. A partial comparison cannot establish equivalence. */
export function CompareSnapshotRows(frozen: SnapshotData, live: SnapshotData, primaryKeys: readonly string[] = []): SnapshotComparison {
    const liveFields = new Map(live.Columns.map(column => [column.Name, column]));
    const shared = frozen.Columns.filter(column => liveFields.has(column.Name));
    const { keys, navigation } = comparisonFields(frozen, live, primaryKeys);
    const compared = [...new Set([...shared.map(column => column.Name), ...keys, ...navigation])];
    const frozenIndex = keyedRows(frozen.Rows, keys);
    const liveIndex = keyedRows(live.Rows, keys);
    const before = frozenIndex && liveIndex ? frozenIndex : positionalRows(frozen.Rows);
    const after = frozenIndex && liveIndex ? liveIndex : positionalRows(live.Rows);
    const result: SnapshotComparison = {
        AddedRows: 0, RemovedRows: 0, ModifiedCells: 0, UnchangedRows: 0, SampleDiffs: [],
        LiveRowCount: live.Rows.length, FrozenRowCount: frozen.Rows.length,
        SchemaChanged: shared.length !== frozen.Columns.length || shared.length !== live.Columns.length ||
            shared.some(column => {
                const current = liveFields.get(column.Name);
                return column.Type !== current?.Type || column.RecordIDFieldName !== current?.RecordIDFieldName ||
                    Boolean(column.IsPrimaryKey) !== Boolean(current?.IsPrimaryKey);
            }),
        Complete: hasCompleteCoverage(frozen, keys, navigation) && hasCompleteCoverage(live, keys, navigation),
    };
    const sample = (Kind: SnapshotComparison['SampleDiffs'][number]['Kind'], RowLabel: string, Summary: string): void => {
        if (result.SampleDiffs.length < sampleLimit) result.SampleDiffs.push({ Kind, RowLabel, Summary });
    };
    for (const [key, row] of after) {
        const previous = before.get(key);
        if (!previous) {
            result.AddedRows++;
            sample('added', key, 'Added since the snapshot was frozen.');
            continue;
        }
        const changed = compared.filter(name => JSON.stringify(previous[name]) !== JSON.stringify(row[name]));
        if (changed.length) {
            result.ModifiedCells += changed.length;
            sample('modified', key, changed.join(', '));
        } else {
            result.UnchangedRows++;
        }
    }
    for (const key of before.keys()) {
        if (after.has(key)) continue;
        result.RemovedRows++;
        sample('removed', key, 'Absent from current results.');
    }
    return result;
}

/** Safe structural comparison between two already-projected frozen/live Diagram or Workflow scenes (§2.7.3). */
export interface DiagramSceneComparison {
    Valid: boolean;
    SourceTypeChanged: boolean;
    PageChanged: boolean;
    VersionChanged: boolean;
    AddedNodes: number;
    RemovedNodes: number;
    ModifiedNodes: number;
    AddedEdges: number;
    RemovedEdges: number;
    ModifiedEdges: number;
    AddedGroups: number;
    RemovedGroups: number;
    ModifiedGroups: number;
    CardMaskDelta: number;
    ErrorMessage?: string;
}

interface ElementDiffCounts {
    Added: number;
    Removed: number;
    Modified: number;
}

interface Point2D {
    X: number;
    Y: number;
}

const ENDPOINT_NODE_TOLERANCE_PX = 8; // Port/marker attachment tolerance around node bounds when matching connector anchors.
const COORD_PRECISION = 100; // Two-decimal rounding matching project-for-freeze coordinate quantization.

function roundCoord(n: number): number {
    return Math.round(n * COORD_PRECISION) / COORD_PRECISION;
}

function rectSignature(b: { X: number; Y: number; Width: number; Height: number }): string {
    return `${roundCoord(b.X)},${roundCoord(b.Y)},${roundCoord(b.Width)},${roundCoord(b.Height)}`;
}

function rectDistance(
    a: { X: number; Y: number; Width: number; Height: number },
    b: { X: number; Y: number; Width: number; Height: number },
): number {
    const aCx = a.X + a.Width / 2;
    const aCy = a.Y + a.Height / 2;
    const bCx = b.X + b.Width / 2;
    const bCy = b.Y + b.Height / 2;
    return Math.hypot(aCx - bCx, aCy - bCy) + Math.abs(a.Width - b.Width) + Math.abs(a.Height - b.Height);
}

function pointDistance(a: Point2D, b: Point2D): number {
    return Math.hypot(a.X - b.X, a.Y - b.Y);
}

function nodeExactKey(n: ProjectedFrozenSceneNode): string {
    const subtitle = n.SubtitleRuns.map((r) => r.Text).join('\n');
    return JSON.stringify([n.Kind, n.Label, n.HasMaskedCard, rectSignature(n.Bounds), subtitle]);
}

function nodeIdentityKey(n: ProjectedFrozenSceneNode): string {
    return JSON.stringify([n.Kind, n.Label, n.HasMaskedCard]);
}

/** Pairs items 1-to-1 by an exact key; returns indices of unpaired frozen and live items. */
function pairByExactKey<T>(
    frozen: readonly T[],
    live: readonly T[],
    frozenRem: number[],
    liveRem: number[],
    keyOf: (item: T) => string,
): number {
    const liveBuckets = new Map<string, number[]>();
    for (const li of liveRem) {
        const k = keyOf(live[li]);
        const bucket = liveBuckets.get(k);
        if (bucket) bucket.push(li);
        else liveBuckets.set(k, [li]);
    }
    const matchedLive = new Set<number>();
    const nextFrozen: number[] = [];
    let paired = 0;
    for (const fi of frozenRem) {
        const bucket = liveBuckets.get(keyOf(frozen[fi]));
        if (bucket && bucket.length > 0) {
            matchedLive.add(bucket.shift()!);
            paired++;
        } else {
            nextFrozen.push(fi);
        }
    }
    frozenRem.length = 0;
    frozenRem.push(...nextFrozen);
    const nextLive = liveRem.filter((li) => !matchedLive.has(li));
    liveRem.length = 0;
    liveRem.push(...nextLive);
    return paired;
}

/** Pairs remaining items sharing a bucket key greedily by lowest cost (deterministic tie-break). */
function pairByBucketWithCost<T>(
    frozen: readonly T[],
    live: readonly T[],
    frozenRem: number[],
    liveRem: number[],
    bucketKey: (item: T) => string,
    costOf: (a: T, b: T) => number,
): number {
    const candidates: Array<{ fi: number; li: number; cost: number }> = [];
    const liveByBucket = new Map<string, number[]>();
    for (const li of liveRem) {
        const k = bucketKey(live[li]);
        const list = liveByBucket.get(k);
        if (list) list.push(li);
        else liveByBucket.set(k, [li]);
    }
    for (const fi of frozenRem) {
        const matches = liveByBucket.get(bucketKey(frozen[fi]));
        if (!matches) continue;
        for (const li of matches) {
            candidates.push({ fi, li, cost: costOf(frozen[fi], live[li]) });
        }
    }
    candidates.sort((a, b) => a.cost - b.cost || a.fi - b.fi || a.li - b.li);
    const usedFrozen = new Set<number>();
    const usedLive = new Set<number>();
    let paired = 0;
    for (const c of candidates) {
        if (usedFrozen.has(c.fi) || usedLive.has(c.li)) continue;
        usedFrozen.add(c.fi);
        usedLive.add(c.li);
        paired++;
    }
    if (paired > 0) {
        const nextFrozen = frozenRem.filter((fi) => !usedFrozen.has(fi));
        const nextLive = liveRem.filter((li) => !usedLive.has(li));
        frozenRem.length = 0;
        frozenRem.push(...nextFrozen);
        liveRem.length = 0;
        liveRem.push(...nextLive);
    }
    return paired;
}

/** Content-based node diff independent of ordinal SceneIDs (label, kind, geometry). */
function compareFrozenNodes(
    frozenNodes: readonly ProjectedFrozenSceneNode[],
    liveNodes: readonly ProjectedFrozenSceneNode[],
): ElementDiffCounts {
    const frozenRem = frozenNodes.map((_, i) => i);
    const liveRem = liveNodes.map((_, i) => i);
    pairByExactKey(frozenNodes, liveNodes, frozenRem, liveRem, nodeExactKey);

    let modified = 0;
    modified += pairByBucketWithCost(
        frozenNodes,
        liveNodes,
        frozenRem,
        liveRem,
        nodeIdentityKey,
        (a, b) => rectDistance(a.Bounds, b.Bounds),
    );
    modified += pairByExactKey(
        frozenNodes,
        liveNodes,
        frozenRem,
        liveRem,
        (n) => `${n.Kind}|${rectSignature(n.Bounds)}`,
    );
    modified += pairByExactKey(frozenNodes, liveNodes, frozenRem, liveRem, (n) => rectSignature(n.Bounds));
    return { Added: liveRem.length, Removed: frozenRem.length, Modified: modified };
}

/** Extracts exact start and end coordinates from an SVG path string. */
function parsePathEndpoints(pathD: string): { Start: Point2D; End: Point2D } | null {
    const tokens = pathD.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g);
    if (!tokens || tokens.length === 0) return null;
    let idx = 0;
    let cx = 0;
    let cy = 0;
    let start: Point2D | null = null;
    let subpathStart: Point2D = { X: 0, Y: 0 };
    let cmd = '';
    const nextNum = (): number => (idx < tokens.length ? Number(tokens[idx++]) : NaN);
    const isCmd = (tok: string): boolean => /^[a-zA-Z]$/.test(tok);

    while (idx < tokens.length) {
        if (isCmd(tokens[idx])) {
            cmd = tokens[idx++];
            if (cmd === 'Z' || cmd === 'z') {
                cx = subpathStart.X;
                cy = subpathStart.Y;
                continue;
            }
        }
        if (!cmd) break;
        const rel = cmd === cmd.toLowerCase();
        const upper = cmd.toUpperCase();
        if (upper === 'H') {
            const x = nextNum();
            if (!Number.isFinite(x)) break;
            cx = rel ? cx + x : x;
        } else if (upper === 'V') {
            const y = nextNum();
            if (!Number.isFinite(y)) break;
            cy = rel ? cy + y : y;
        } else if (upper === 'M' || upper === 'L' || upper === 'T') {
            const x = nextNum();
            const y = nextNum();
            if (!Number.isFinite(x) || !Number.isFinite(y)) break;
            cx = rel ? cx + x : x;
            cy = rel ? cy + y : y;
            if (upper === 'M') {
                subpathStart = { X: cx, Y: cy };
                if (!start) start = { X: roundCoord(cx), Y: roundCoord(cy) };
                cmd = rel ? 'l' : 'L';
            }
        } else if (upper === 'Q' || upper === 'S') {
            idx += 2;
            const x = nextNum();
            const y = nextNum();
            if (!Number.isFinite(x) || !Number.isFinite(y)) break;
            cx = rel ? cx + x : x;
            cy = rel ? cy + y : y;
        } else if (upper === 'C') {
            idx += 4;
            const x = nextNum();
            const y = nextNum();
            if (!Number.isFinite(x) || !Number.isFinite(y)) break;
            cx = rel ? cx + x : x;
            cy = rel ? cy + y : y;
        } else if (upper === 'A') {
            idx += 5;
            const x = nextNum();
            const y = nextNum();
            if (!Number.isFinite(x) || !Number.isFinite(y)) break;
            cx = rel ? cx + x : x;
            cy = rel ? cy + y : y;
        } else {
            break;
        }
        if (!start) start = { X: roundCoord(cx), Y: roundCoord(cy) };
    }
    return start ? { Start: start, End: { X: roundCoord(cx), Y: roundCoord(cy) } } : null;
}

function findAnchoredNodeKey(pt: Point2D, nodes: readonly ProjectedFrozenSceneNode[]): string | null {
    let bestKey: string | null = null;
    let bestDist = Infinity;
    for (const n of nodes) {
        const b = n.Bounds;
        if (
            pt.X >= b.X - ENDPOINT_NODE_TOLERANCE_PX &&
            pt.X <= b.X + b.Width + ENDPOINT_NODE_TOLERANCE_PX &&
            pt.Y >= b.Y - ENDPOINT_NODE_TOLERANCE_PX &&
            pt.Y <= b.Y + b.Height + ENDPOINT_NODE_TOLERANCE_PX
        ) {
            const dx = Math.max(b.X - pt.X, 0, pt.X - (b.X + b.Width));
            const dy = Math.max(b.Y - pt.Y, 0, pt.Y - (b.Y + b.Height));
            const dist = Math.hypot(dx, dy);
            if (dist < bestDist) {
                bestDist = dist;
                bestKey = `node:${nodeExactKey(n)}`;
            }
        }
    }
    return bestKey;
}

interface NormalizedEdgeDescriptor {
    ExactKey: string;
    StartAnchor: string;
    EndAnchor: string;
    StartPt: Point2D;
    EndPt: Point2D;
    Label: string;
}

function describeFrozenEdge(
    edge: ProjectedFrozenSceneEdge,
    nodes: readonly ProjectedFrozenSceneNode[],
): NormalizedEdgeDescriptor {
    const parsed = parsePathEndpoints(edge.PathD) ?? parsePathEndpoints(edge.LinePathD);
    const startPt: Point2D = parsed?.Start ?? edge.StartMarker?.Tip ?? { X: 0, Y: 0 };
    const endPt: Point2D = parsed?.End ?? edge.EndMarker?.Tip ?? { X: 0, Y: 0 };
    const startAnchor = findAnchoredNodeKey(startPt, nodes) ?? `pt:${startPt.X},${startPt.Y}`;
    const endAnchor = findAnchoredNodeKey(endPt, nodes) ?? `pt:${endPt.X},${endPt.Y}`;
    const labelText = edge.Label ?? edge.LabelRuns.map((r) => r.Text).join(' ');
    const exactKey = JSON.stringify([
        edge.PathD,
        edge.LinePathD,
        edge.Label ?? '',
        edge.LabelRuns.map((r) => r.Text),
        edge.LineStyle,
        edge.Color,
        edge.StrokeWidth,
        edge.StartMarker?.Kind ?? '',
        edge.EndMarker?.Kind ?? '',
    ]);
    return { ExactKey: exactKey, StartAnchor: startAnchor, EndAnchor: endAnchor, StartPt: startPt, EndPt: endPt, Label: labelText };
}

/** Content- and geometry-based connector diff covering endpoints, retargets, labels, and routing. */
function compareFrozenEdges(
    frozenEdges: readonly ProjectedFrozenSceneEdge[],
    liveEdges: readonly ProjectedFrozenSceneEdge[],
    frozenNodes: readonly ProjectedFrozenSceneNode[],
    liveNodes: readonly ProjectedFrozenSceneNode[],
): ElementDiffCounts {
    const frozenDesc = frozenEdges.map((e) => describeFrozenEdge(e, frozenNodes));
    const liveDesc = liveEdges.map((e) => describeFrozenEdge(e, liveNodes));
    const frozenRem = frozenDesc.map((_, i) => i);
    const liveRem = liveDesc.map((_, i) => i);

    pairByExactKey(frozenDesc, liveDesc, frozenRem, liveRem, (d) => d.ExactKey);

    let modified = 0;
    // Same source and target endpoints: connector label, routing/waypoints, style, or markers changed.
    modified += pairByBucketWithCost(
        frozenDesc,
        liveDesc,
        frozenRem,
        liveRem,
        (d) => `${d.StartAnchor}=>${d.EndAnchor}`,
        (a, b) => (a.Label === b.Label ? 0 : 1) + pointDistance(a.StartPt, b.StartPt) + pointDistance(a.EndPt, b.EndPt),
    );
    // Shared source or shared target endpoint: connector retargeted or re-sourced.
    modified += pairByBucketWithCost(
        frozenDesc,
        liveDesc,
        frozenRem,
        liveRem,
        (d) => d.StartAnchor,
        (a, b) => (a.Label === b.Label ? 0 : 1000) + pointDistance(a.EndPt, b.EndPt),
    );
    modified += pairByBucketWithCost(
        frozenDesc,
        liveDesc,
        frozenRem,
        liveRem,
        (d) => d.EndAnchor,
        (a, b) => (a.Label === b.Label ? 0 : 1000) + pointDistance(a.StartPt, b.StartPt),
    );
    return { Added: liveRem.length, Removed: frozenRem.length, Modified: modified };
}

/** Content-based group/swimlane diff independent of ordinal SceneIDs. */
function compareFrozenGroups(
    frozenGroups: readonly ProjectedFrozenSceneGroup[],
    liveGroups: readonly ProjectedFrozenSceneGroup[],
): ElementDiffCounts {
    const frozenRem = frozenGroups.map((_, i) => i);
    const liveRem = liveGroups.map((_, i) => i);
    pairByExactKey(
        frozenGroups,
        liveGroups,
        frozenRem,
        liveRem,
        (g) => JSON.stringify([g.Kind, g.Label, rectSignature(g.Bounds)]),
    );
    let modified = 0;
    modified += pairByBucketWithCost(
        frozenGroups,
        liveGroups,
        frozenRem,
        liveRem,
        (g) => `${g.Kind}|${g.Label}`,
        (a, b) => rectDistance(a.Bounds, b.Bounds),
    );
    modified += pairByExactKey(
        frozenGroups,
        liveGroups,
        frozenRem,
        liveRem,
        (g) => `${g.Kind}|${rectSignature(g.Bounds)}`,
    );
    return { Added: liveRem.length, Removed: frozenRem.length, Modified: modified };
}

/**
 * Compares two validated `ProjectedFrozenDiagramScene` payloads structurally without ever
 * accessing unprojected raw source documents or live KPI card results (§2.7.3).
 */
export function CompareDiagramFrozenScenes(
    frozenScene: string | ProjectedFrozenDiagramScene | null | undefined,
    liveScene: string | ProjectedFrozenDiagramScene | null | undefined,
): DiagramSceneComparison {
    const empty: DiagramSceneComparison = {
        Valid: false,
        SourceTypeChanged: false,
        PageChanged: false,
        VersionChanged: false,
        AddedNodes: 0,
        RemovedNodes: 0,
        ModifiedNodes: 0,
        AddedEdges: 0,
        RemovedEdges: 0,
        ModifiedEdges: 0,
        AddedGroups: 0,
        RemovedGroups: 0,
        ModifiedGroups: 0,
        CardMaskDelta: 0,
    };
    const left = ValidateProjectedFrozenDiagramScene(frozenScene);
    if (!left.Valid || !left.Scene) {
        return { ...empty, ErrorMessage: left.ErrorMessage ?? 'Frozen scene is invalid.' };
    }
    const right = ValidateProjectedFrozenDiagramScene(liveScene);
    if (!right.Valid || !right.Scene) {
        return { ...empty, ErrorMessage: right.ErrorMessage ?? 'Live scene is invalid.' };
    }
    const f = left.Scene;
    const l = right.Scene;
    const nodeDiff = compareFrozenNodes(f.Nodes, l.Nodes);
    const edgeDiff = compareFrozenEdges(f.Edges, l.Edges, f.Nodes, l.Nodes);
    const groupDiff = compareFrozenGroups(f.Groups, l.Groups);
    return {
        Valid: true,
        SourceTypeChanged: f.SourceType !== l.SourceType,
        PageChanged: f.PageID !== l.PageID,
        VersionChanged: f.SourceVersionID !== l.SourceVersionID,
        AddedNodes: nodeDiff.Added,
        RemovedNodes: nodeDiff.Removed,
        ModifiedNodes: nodeDiff.Modified,
        AddedEdges: edgeDiff.Added,
        RemovedEdges: edgeDiff.Removed,
        ModifiedEdges: edgeDiff.Modified,
        AddedGroups: groupDiff.Added,
        RemovedGroups: groupDiff.Removed,
        ModifiedGroups: groupDiff.Modified,
        CardMaskDelta: l.Cards.length - f.Cards.length,
    };
}
