/**
 * Pure L0 deterministic declarative layout & SVG renderer relocated into
 * `@memberjunction/diagram-core/presets` (§3.4).
 *
 * Preserves exact arithmetic, coordinate rounding, ordering, escaping, and SVG Data Contract v1
 * markup so `packages/AI/Diagrams` goldens match byte-for-byte, while exposing
 * `ComputeDeclarativeDiagramLayout` for editable preset initialization (`to-document.ts`).
 */
import dagre from '@dagrejs/dagre';
import {
    DECLARATIVE_DIAGRAM_CONTRACT_VERSION,
    DECLARATIVE_DIAGRAM_CSS,
    type DeclarativeDiagramCard,
    type DeclarativeDiagramEdge,
    type DeclarativeDiagramNode,
    type DeclarativeDiagramSpec,
} from './declarative-spec.js';

const esc = (s: unknown): string =>
    String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

/**
 * Character-class width table for accurate server-side SVG label measurement without a DOM.
 */
export function MeasureDeclarativeTextWidth(text: string | undefined, fontSizePx: number): number {
    if (!text) return 0;
    let units = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if ('ilj1.,:;|!\'`'.includes(ch)) units += 0.30;
        else if ('ftr()[]{}'.includes(ch)) units += 0.38;
        else if (ch === ' ') units += 0.28;
        else if ('mw@#%'.includes(ch)) units += 0.82;
        else if ('MW'.includes(ch)) units += 0.88;
        else if (ch >= 'A' && ch <= 'Z') units += 0.68;
        else units += 0.56;
    }
    return Math.ceil(units * fontSizePx);
}

/** Top header margin (px) above lanes in declarative layouts. */
const TOP = 68;
/** Left canvas margin (px) in declarative layouts. */
const LEFT = 24;
/** Vertical inner padding (px) inside each horizontal lane. */
const LANE_PAD = 28;
/** Row height (px) per horizontal lane band. */
const ROW_H = 70;
/** Vertical gap (px) between rows within a lane. */
const GAP_Y = 22;

/** Positioned node coordinates computed by the declarative layout engine. */
export interface DeclarativePositionedNode {
    ID: string;
    X: number;
    Y: number;
    Width: number;
    Height: number;
    Row?: number;
    LaneID: string;
}

/** Positioned lane/stage/phase frame computed by the declarative layout engine. */
export interface DeclarativePositionedLane {
    ID: string;
    Label: string;
    Sublabel?: string;
    Role?: string;
    X: number;
    Y: number;
    Width: number;
    Height: number;
    LabelWidth: number;
    Vertical?: boolean;
}

/** Routed edge geometry computed by the declarative layout engine. */
export interface DeclarativeRoutedEdge extends DeclarativeDiagramEdge {
    id: string; // case-violation-ok-legacy-back-compat: JSON wire-format schema key
    PathD: string;
    LabelX?: number;
    LabelY?: number;
    Anchor?: 'start' | 'middle' | 'end';
    IsMain?: boolean;
    Order?: number;
    /** Exact horizontal row Y coordinate computed for sequence diagram messages. */
    MessageY?: number;
}

/** Complete deterministic layout output shared by SVG rendering and editable preset conversion. */
export interface DeclarativeLayoutOutput {
    Nodes: Record<string, DeclarativePositionedNode>;
    Lanes: DeclarativePositionedLane[];
    Edges: DeclarativeRoutedEdge[];
    Width: number;
    Bottom: number;
    Lifelines?: Array<{ ID: string; X: number; Y1: number; Y2: number }>;
    SequenceDots?: Array<{ X: number; Y: number; Role?: string }>;
}

interface Box extends DeclarativePositionedNode {
    l: number;
    r: number;
    t: number;
    b: number;
}

function nodeSize(n: DeclarativeDiagramNode): { Width: number; Height: number } {
    const stepExtra = n.step ? 28 : 0;
    const w = Math.max(
        144,
        MeasureDeclarativeTextWidth(n.label, 13.5) + 38 + stepExtra,
        MeasureDeclarativeTextWidth(n.sublabel, 11.5) + 38,
    );
    return n.kind === 'decision' ? { Width: w + 36, Height: 70 } : { Width: w, Height: 58 };
}

function toBox(p: DeclarativePositionedNode): Box {
    return { ...p, l: p.X - p.Width / 2, r: p.X + p.Width / 2, t: p.Y - p.Height / 2, b: p.Y + p.Height / 2 };
}

type Segment = [number, number, number, number];
type OrthogonalOpts = { sidePort: boolean; channelY: number; gapX?: number; channelOffset: number; clearanceY?: number };

function routeForwardOrthogonal(s: Box, t: Box, opts: OrthogonalOpts): { d: string; segs: Segment[] } {
    const mx = (opts.gapX ?? Math.round((s.r + t.l) / 2)) - (opts.sidePort ? 0 : 12 + opts.channelOffset);
    if (Math.abs(s.Y - t.Y) < 1) {
        return { d: `M${s.r} ${s.Y}H${t.l}`, segs: [[s.r, s.Y, t.l, t.Y]] };
    }
    if (opts.sidePort) {
        return {
            d: `M${s.r} ${s.Y}H${mx}V${t.Y}H${t.l}`,
            segs: [[s.r, s.Y, mx, s.Y], [mx, s.Y, mx, t.Y], [mx, t.Y, t.l, t.Y]],
        };
    }
    const sy = t.Y > s.Y ? s.b : s.t;
    const cy = opts.channelY;
    return {
        d: `M${s.X} ${sy}V${cy}H${mx}V${t.Y}H${t.l}`,
        segs: [[s.X, sy, s.X, cy], [s.X, cy, mx, cy], [mx, cy, mx, t.Y], [mx, t.Y, t.l, t.Y]],
    };
}

function routeOrthogonal(s: Box, t: Box, opts: OrthogonalOpts): { d: string; segs: Segment[] } {
    if (t.l - s.r >= 24) return routeForwardOrthogonal(s, t, opts);
    if (s.l - t.r >= 24) {
        if (s.LaneID !== t.LaneID && t.Y > s.Y) {
            const y0 = opts.channelY - opts.channelOffset;
            return {
                d: `M${s.X} ${s.b}V${y0}H${t.X}V${t.t}`,
                segs: [[s.X, s.b, s.X, y0], [s.X, y0, t.X, y0], [t.X, y0, t.X, t.t]],
            };
        }
        const y0 = (opts.clearanceY ?? Math.min(s.t, t.t)) - 16 - opts.channelOffset;
        return {
            d: `M${s.X} ${s.t}V${y0}H${t.X}V${t.t}`,
            segs: [[s.X, s.t, s.X, y0], [s.X, y0, t.X, y0], [t.X, y0, t.X, t.t]],
        };
    }
    const down = t.Y > s.Y;
    const sy = down ? s.b : s.t;
    const ty = down ? t.t : t.b;
    const my = Math.round((sy + ty) / 2);
    return {
        d: `M${s.X} ${sy}V${my}H${t.X}V${ty}`,
        segs: [[s.X, sy, s.X, my], [s.X, my, t.X, my], [t.X, my, t.X, ty]],
    };
}

function placeEdgeLabel(
    label: string | undefined,
    segs: Segment[],
    boxes: Box[],
    placed: Array<{ x: number; y: number; w: number; h: number }>,
): { LabelX?: number; LabelY?: number; Anchor?: 'start' | 'middle' | 'end' } {
    if (!label) return {};
    const w = MeasureDeclarativeTextWidth(label, 11.5) + 8;
    const h = 15;
    const cands = [...segs]
        .sort(
            (a, b) =>
                (a[1] === a[3] ? 0 : 1) - (b[1] === b[3] ? 0 : 1) ||
                Math.hypot(b[2] - b[0], b[3] - b[1]) - Math.hypot(a[2] - a[0], a[3] - a[1]),
        )
        .map(([x1, y1, x2, y2]) =>
            y1 === y2
                ? { lx: Math.round((x1 + x2) / 2), ly: y1 - 7, anchor: 'middle' as const, bx: Math.round((x1 + x2) / 2 - w / 2), by: y1 - 18 }
                : { lx: x1 + 6, ly: Math.round((y1 + y2) / 2 + 4), anchor: 'start' as const, bx: x1 + 4, by: Math.round((y1 + y2) / 2 - 7) },
        );
    const obstacles = [...boxes.map((b) => ({ x: b.l - 4, y: b.t - 4, w: b.Width + 8, h: b.Height + 8 })), ...placed];
    const hit = (c: { bx: number; by: number }) =>
        obstacles.some((r) => c.bx < r.x + r.w && c.bx + w > r.x && c.by < r.y + r.h && c.by + h > r.y);
    const chosen = cands.find((c) => !hit(c)) ?? cands[0];
    if (!chosen) return {};
    placed.push({ x: chosen.bx, y: chosen.by, w, h });
    return { LabelX: chosen.lx, LabelY: chosen.ly, Anchor: chosen.anchor };
}

function buildDagreRanking(spec: DeclarativeDiagramSpec, rankSep: number): dagre.graphlib.Graph {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: 24, ranksep: rankSep });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of spec.nodes) {
        const s = nodeSize(n);
        g.setNode(n.id, { width: s.Width, height: s.Height });
    }
    for (const e of spec.edges) g.setEdge(e.from, e.to);
    dagre.layout(g);
    return g;
}

function computeExplicitColCenters(
    spec: DeclarativeDiagramSpec,
    laneLabelW: number,
    rankSep: number,
): Map<number, number> | null {
    if (!spec.nodes.some((n) => typeof n.col === 'number')) return null;
    const cols = [...new Set(spec.nodes.map((n) => n.col ?? 0))].sort((a, b) => a - b);
    const colCenters = new Map<number, number>();
    let curX = LEFT + laneLabelW + 28;
    for (const c of cols) {
        const maxW = Math.max(150, ...spec.nodes.filter((n) => (n.col ?? 0) === c).map((n) => nodeSize(n).Width));
        colCenters.set(c, curX + Math.round(maxW / 2));
        curX += maxW + rankSep;
    }
    return colCenters;
}

function placeHorizontalBandNodes(
    spec: DeclarativeDiagramSpec,
    g: dagre.graphlib.Graph,
    colCenters: Map<number, number> | null,
    laneLabelW: number,
): { pos: Record<string, DeclarativePositionedNode>; lanes: DeclarativePositionedLane[]; bottom: number } {
    const minL = Math.min(...spec.nodes.map((n) => g.node(n.id).x - nodeSize(n).Width / 2));
    const x0 = LEFT + laneLabelW + 28 - minL;
    const pos: Record<string, DeclarativePositionedNode> = {};
    const lanes: DeclarativePositionedLane[] = [];
    let y = TOP;

    for (const lane of spec.lanes) {
        const rows: Array<Array<{ x: number; w: number }>> = [];
        const members = spec.nodes
            .filter((n) => n.lane === lane.id)
            .sort((a, b) => (colCenters && typeof a.col === 'number' && typeof b.col === 'number' ? a.col - b.col : g.node(a.id).x - g.node(b.id).x));

        for (const n of members) {
            const s = nodeSize(n);
            const cx = colCenters && typeof n.col === 'number' ? colCenters.get(n.col)! : Math.round(g.node(n.id).x + x0);
            let row = rows.findIndex((r) => r.every((o) => Math.abs(o.x - cx) > (o.w + s.Width) / 2 + 18));
            if (row < 0) {
                rows.push([]);
                row = rows.length - 1;
            }
            rows[row]!.push({ x: cx, w: s.Width });
            pos[n.id] = { ID: n.id, ...s, X: cx, Y: 0, Row: row, LaneID: lane.id };
        }
        const rowCount = Math.max(1, rows.length);
        const h = rowCount * ROW_H + (rowCount - 1) * GAP_Y + 2 * LANE_PAD;
        for (const n of members) {
            pos[n.id]!.Y = y + LANE_PAD + (pos[n.id]!.Row ?? 0) * (ROW_H + GAP_Y) + ROW_H / 2;
        }
        lanes.push({ ID: lane.id, Label: lane.label, Sublabel: lane.sublabel, Role: lane.role, X: LEFT, Y: y, Width: 0, Height: h, LabelWidth: laneLabelW });
        y += h;
    }
    return { pos, lanes, bottom: y };
}

function routeHorizontalBandEdges(
    spec: DeclarativeDiagramSpec,
    pos: Record<string, DeclarativePositionedNode>,
    lanes: DeclarativePositionedLane[],
): DeclarativeRoutedEdge[] {
    const laneById = new Map(lanes.map((l) => [l.ID, l]));
    const main = spec.mainPath ?? [];
    const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
    const gapChannels = new Map<number, number>();
    const allBoxes = Object.values(pos).map(toBox);

    return spec.edges.map((e, i) => {
        const s = toBox(pos[e.from]!);
        const t = toBox(pos[e.to]!);
        const sLane = laneById.get(s.LaneID)!;
        const outs = spec.edges.filter((o) => o.from === e.from);
        const mainIdx = main.indexOf(e.from);
        const mainFlag = (mainIdx >= 0 && main[mainIdx + 1] === e.to) || e.role === 'emphasis';
        const sidePort = mainFlag || s.LaneID === t.LaneID || outs.length === 1;
        const channelY = t.Y > s.Y ? sLane.Y + sLane.Height : sLane.Y;

        const forwardOuts = [
            ...outs.map((o) => toBox(pos[o.to]!).l),
            ...allBoxes.filter((b) => b.LaneID === s.LaneID).map((b) => b.l),
        ].filter((l) => l - s.r >= 24);
        const nextL = forwardOuts.length ? Math.min(...forwardOuts) : Infinity;
        const gapX = Number.isFinite(nextL) ? Math.round((s.r + nextL) / 2) : undefined;
        const gapBucket = gapX !== undefined ? Math.round(gapX / 24) : Math.round(s.r / 24);

        let channelOffset = 0;
        if (!sidePort || s.l - t.r >= 24) {
            const count = gapChannels.get(gapBucket) ?? 0;
            channelOffset = count * 10;
            gapChannels.set(gapBucket, count + 1);
        }

        let clearanceY: number | undefined;
        if (s.l - t.r >= 24) {
            const between = allBoxes.filter((b) => b.LaneID === s.LaneID && b.X >= Math.min(s.X, t.X) - 10 && b.X <= Math.max(s.X, t.X) + 10);
            clearanceY = Math.min(s.t, t.t, ...between.map((b) => b.t));
        }

        const r = routeOrthogonal(s, t, { sidePort, channelY, gapX, channelOffset, clearanceY });
        const fullLabel = e.data ? (e.label ? `${e.label} [${e.data}]` : `[${e.data}]`) : e.label;
        const lbl = placeEdgeLabel(fullLabel, r.segs, allBoxes, placedLabels);
        return { ...e, id: e.id ?? `e${i + 1}`, PathD: r.d, IsMain: mainFlag, ...lbl };
    });
}

function layoutHorizontalBands(spec: DeclarativeDiagramSpec): DeclarativeLayoutOutput {
    const laneLabelW = Math.max(128, ...spec.lanes.map((l) => MeasureDeclarativeTextWidth(l.label.toUpperCase(), 11.5) + 34));
    const maxEdgeLabelW = Math.max(
        0,
        ...spec.edges.map((e) => {
            const txt = e.data ? (e.label ? `${e.label} [${e.data}]` : `[${e.data}]`) : e.label;
            return txt ? MeasureDeclarativeTextWidth(txt, 11.5) : 0;
        }),
    );
    const rankSep = Math.max(96, maxEdgeLabelW + 28);
    const g = buildDagreRanking(spec, rankSep);
    const colCenters = computeExplicitColCenters(spec, laneLabelW, rankSep);
    const { pos, lanes, bottom } = placeHorizontalBandNodes(spec, g, colCenters, laneLabelW);

    const right = Math.max(...Object.values(pos).map((p) => p.X + p.Width / 2)) + 36;
    for (const l of lanes) l.Width = right - LEFT;
    const edges = routeHorizontalBandEdges(spec, pos, lanes);
    return { Nodes: pos, Lanes: lanes, Edges: edges, Width: right + LEFT, Bottom: bottom };
}

function routeStageColumnEdges(
    spec: DeclarativeDiagramSpec,
    pos: Record<string, DeclarativePositionedNode>,
    totalStageH: number,
): DeclarativeRoutedEdge[] {
    const main = spec.mainPath ?? [];
    const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
    const allBoxes = Object.values(pos).map(toBox);
    return spec.edges.map((e, i) => {
        const s = toBox(pos[e.from]!);
        const t = toBox(pos[e.to]!);
        const mainIdx = main.indexOf(e.from);
        const mainFlag = e.role === 'emphasis' || (mainIdx >= 0 && main[mainIdx + 1] === e.to);
        const r = routeOrthogonal(s, t, { sidePort: true, channelY: TOP + totalStageH, gapX: Math.round((s.r + t.l) / 2), channelOffset: 0 });
        const fullLabel = e.data ? (e.label ? `${e.label} · ${e.data}` : e.data) : e.label;
        const lbl = placeEdgeLabel(fullLabel, r.segs, allBoxes, placedLabels);
        return { ...e, id: e.id ?? `f${i + 1}`, PathD: r.d, IsMain: mainFlag, ...lbl };
    });
}

function layoutStageColumns(spec: DeclarativeDiagramSpec): DeclarativeLayoutOutput {
    const headerH = 40;
    const colPadX = 28;
    const stageGap = 68;
    const pos: Record<string, DeclarativePositionedNode> = {};
    const lanes: DeclarativePositionedLane[] = [];
    let curX = LEFT;
    let maxRows = 1;

    const stageMeta = spec.lanes.map((stage) => {
        const members = spec.nodes.filter((n) => n.lane === stage.id);
        const maxNodeW = Math.max(148, MeasureDeclarativeTextWidth(stage.label.toUpperCase(), 11.5) + 40, ...members.map((n) => nodeSize(n).Width));
        const colW = maxNodeW + colPadX * 2;
        maxRows = Math.max(maxRows, members.length, ...members.map((n) => (n.row ?? 0) + 1));
        return { stage, members, colW };
    });

    const bodyH = Math.max(180, maxRows * ROW_H + Math.max(0, maxRows - 1) * GAP_Y + LANE_PAD * 2);
    const totalStageH = headerH + bodyH;

    for (const { stage, members, colW } of stageMeta) {
        const cx = curX + Math.round(colW / 2);
        const count = members.length;
        members.forEach((n, idx) => {
            const s = nodeSize(n);
            const span = count * ROW_H + Math.max(0, count - 1) * GAP_Y;
            const startY = TOP + headerH + Math.round((bodyH - span) / 2) + ROW_H / 2;
            const cy = typeof n.row === 'number' ? TOP + headerH + LANE_PAD + n.row * (ROW_H + GAP_Y) + ROW_H / 2 : startY + idx * (ROW_H + GAP_Y);
            pos[n.id] = { ID: n.id, ...s, X: cx, Y: cy, LaneID: stage.id };
        });
        lanes.push({ ID: stage.id, Label: stage.label, Sublabel: stage.sublabel, Role: stage.role, X: curX, Y: TOP, Width: colW, Height: totalStageH, LabelWidth: colW, Vertical: true });
        curX += colW + stageGap;
    }

    const right = curX - stageGap;
    const edges = routeStageColumnEdges(spec, pos, totalStageH);
    return { Nodes: pos, Lanes: lanes, Edges: edges, Width: right + LEFT, Bottom: TOP + totalStageH };
}

function routeSequenceMessages(
    spec: DeclarativeDiagramSpec,
    pos: Record<string, DeclarativePositionedNode>,
    msgStartY: number,
    msgStepY: number,
    sequenceDots: Array<{ X: number; Y: number; Role?: string }>,
): DeclarativeRoutedEdge[] {
    return spec.edges.map((e, i) => {
        const sx = pos[e.from]!.X;
        const tx = pos[e.to]!.X;
        const y = msgStartY + i * msgStepY;
        const dir = tx >= sx ? 1 : -1;
        const x1 = sx + dir * 6;
        const x2 = tx - dir * 6;
        const self = e.from === e.to;
        sequenceDots.push({ X: sx, Y: y, Role: e.role }, { X: tx, Y: self ? y + 16 : y, Role: e.role });
        const stepBadge = `${i + 1}. `;
        return {
            ...e,
            id: e.id ?? `m${i + 1}`,
            PathD: self ? `M${sx + 6} ${y}H${sx + 42}V${y + 16}H${sx + 6}` : `M${x1} ${y}H${x2}`,
            LabelX: self ? sx + 10 : Math.round((x1 + x2) / 2),
            LabelY: y - 8,
            Anchor: self ? 'start' : 'middle',
            IsMain: e.role !== 'conditional',
            Order: i,
            MessageY: y,
            label: e.label ? `${stepBadge}${e.label}` : `${stepBadge}${e.from} → ${e.to}`,
        };
    });
}

function layoutSequence(spec: DeclarativeDiagramSpec): DeclarativeLayoutOutput {
    const hasPhases = Boolean(spec.phases && spec.phases.length > 0);
    const phaseLabelW = hasPhases ? Math.max(116, ...(spec.phases ?? []).map((p) => MeasureDeclarativeTextWidth(p.label.toUpperCase(), 11.5) + 28)) : 0;
    const boxW = (n: DeclarativeDiagramNode) => Math.max(nodeSize(n).Width, 156);
    const colW = Math.max(210, ...spec.nodes.map((n) => boxW(n) + 40));
    const partH = 56;
    const msgStartY = TOP + partH + 44;
    const msgStepY = 52;
    const pos: Record<string, DeclarativePositionedNode> = {};
    const startX = LEFT + phaseLabelW + (hasPhases ? 20 : 0);

    spec.nodes.forEach((n, idx) => {
        pos[n.id] = { ID: n.id, Width: boxW(n), Height: partH, X: startX + idx * colW + Math.round(colW / 2), Y: TOP + partH / 2, LaneID: n.id };
    });

    const right = startX + spec.nodes.length * colW;
    const lifelineBottom = msgStartY + Math.max(0, spec.edges.length - 1) * msgStepY + 36;
    const lanes: DeclarativePositionedLane[] = (spec.phases ?? []).map((ph) => {
        const y1 = msgStartY + ph.fromMessage * msgStepY - 24;
        const y2 = msgStartY + ph.toMessage * msgStepY + 20;
        return { ID: ph.id, Label: ph.label, Role: 'default', X: LEFT, Y: y1, Width: right - LEFT, Height: Math.max(40, y2 - y1), LabelWidth: phaseLabelW };
    });
    const lifelines = spec.nodes.map((n) => ({ ID: n.id, X: pos[n.id]!.X, Y1: TOP + partH, Y2: lifelineBottom }));
    const sequenceDots: Array<{ X: number; Y: number; Role?: string }> = [];
    const edges = routeSequenceMessages(spec, pos, msgStartY, msgStepY, sequenceDots);
    return { Nodes: pos, Lanes: lanes, Edges: edges, Width: right + LEFT, Bottom: lifelineBottom, Lifelines: lifelines, SequenceDots: sequenceDots };
}

/** Computes exact deterministic layout geometry for any of the four declarative diagram kinds. */
export function ComputeDeclarativeDiagramLayout(spec: DeclarativeDiagramSpec): DeclarativeLayoutOutput {
    if (spec.kind === 'sequence') return layoutSequence(spec);
    if (spec.kind === 'dataflow') return layoutStageColumns(spec);
    return layoutHorizontalBands(spec);
}

function wrapText(text: string, maxChars: number): string[] {
    if (!text) return [];
    const words: string[] = [];
    for (let w of text.split(/\s+/)) {
        while (w.length > maxChars) {
            words.push(w.slice(0, maxChars));
            w = w.slice(maxChars);
        }
        if (w) words.push(w);
    }
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
        if ((cur + ' ' + w).trim().length > maxChars && cur) {
            lines.push(cur);
            cur = w;
        } else {
            cur = (cur + ' ' + w).trim();
        }
    }
    if (cur) lines.push(cur);
    return lines;
}

function renderLanesSvg(lanes: DeclarativePositionedLane[], isSequence: boolean): string[] {
    return lanes.map((l, i) => {
        const roleAttr = l.Role && l.Role !== 'default' ? ` data-lane-role="${esc(l.Role)}"` : '';
        if (l.Vertical) {
            return (
                `<g class="lane${i % 2 ? ' alt' : ''}" data-lane-id="${esc(l.ID)}"${roleAttr}>` +
                `<rect x="${l.X}" y="${l.Y}" width="${l.Width}" height="${l.Height}" rx="8" fill="#f6f8fa" stroke="#d1d9e0"/>` +
                `<line x1="${l.X}" y1="${l.Y + 38}" x2="${l.X + l.Width}" y2="${l.Y + 38}" stroke="#d1d9e0"/>` +
                `<text x="${l.X + Math.round(l.Width / 2)}" y="${l.Y + 24}" text-anchor="middle">${esc(l.Label)}</text>` +
                `</g>`
            );
        }
        return (
            `<g class="lane${i % 2 ? ' alt' : ''}" data-lane-id="${esc(l.ID)}"${roleAttr}>` +
            `<rect x="${l.X}" y="${l.Y}" width="${l.Width}" height="${l.Height}" rx="${isSequence ? 6 : 0}" fill="#f6f8fa" stroke="#d1d9e0"/>` +
            `<text x="${l.X + 14}" y="${l.Y + Math.round(l.Height / 2) + 4}">${esc(l.Label)}</text>` +
            `<line x1="${l.X + l.LabelWidth}" y1="${l.Y}" x2="${l.X + l.LabelWidth}" y2="${l.Y + l.Height}" stroke="#d1d9e0"/>` +
            `</g>`
        );
    });
}

function renderEdgesSvg(edges: DeclarativeRoutedEdge[], prefix: string, nodeLabels: Record<string, string>): string[] {
    return edges.map((e, i) => {
        const role = e.role ?? 'default';
        const isMain = Boolean(e.IsMain);
        const mk = role === 'error' ? 'error' : isMain && role !== 'return' ? 'accent' : 'line';
        const labelMarkup = e.label && e.LabelX !== undefined && e.LabelY !== undefined ? `<text x="${e.LabelX}" y="${e.LabelY}" text-anchor="${e.Anchor ?? 'middle'}">${esc(e.label)}</text>` : '';
        const orderAttr = e.Order !== undefined ? ` data-edge-order="${e.Order}"` : '';
        const aria = `${nodeLabels[e.from] ?? e.from} to ${nodeLabels[e.to] ?? e.to}${e.label ? `, ${e.label}` : ''}`;
        return (
            `<g class="edge" data-edge-id="${esc(e.id)}" data-edge-from="${esc(e.from)}" data-edge-to="${esc(e.to)}" data-edge-role="${esc(role)}"${isMain ? ' data-main-path="true"' : ''}${orderAttr} tabindex="${i === 0 ? 0 : -1}" role="button" aria-label="${esc(aria)}">` +
            `<path d="${esc(e.PathD)}" fill="none" stroke="#8c959f" marker-end="url(#${esc(prefix)}-mk-${mk})"/>${labelMarkup}</g>`
        );
    });
}

function renderNodesSvg(
    spec: DeclarativeDiagramSpec,
    pos: Record<string, DeclarativePositionedNode>,
    mainSet: Set<string>,
    laneLabels: Record<string, string>,
): string[] {
    return spec.nodes.map((n) => {
        const p = toBox(pos[n.id]!);
        const kind = n.kind ?? 'task';
        const shape =
            kind === 'decision'
                ? `<polygon points="${p.l},${p.Y} ${p.l + 18},${p.t} ${p.r - 18},${p.t} ${p.r},${p.Y} ${p.r - 18},${p.b} ${p.l + 18},${p.b}" fill="#ffffff" stroke="#8c959f"/>`
                : `<rect x="${p.l}" y="${p.t}" width="${p.Width}" height="${p.Height}" rx="${kind === 'start' || kind === 'end' ? Math.round(p.Height / 2) : 8}" fill="#ffffff" stroke="#8c959f"/>`;
        const stepMarkup = n.step
            ? `<rect class="step-pill" x="${p.l + 8}" y="${p.t + 8}" width="22" height="16" rx="8" fill="#0969da"/><text class="step-txt" x="${p.l + 19}" y="${p.t + 19.5}" text-anchor="middle">${esc(n.step)}</text>`
            : '';
        const textMarkup = n.sublabel
            ? `<text class="lbl" x="${p.X}" y="${p.Y - 3}" text-anchor="middle">${esc(n.label)}</text><text class="sub" x="${p.X}" y="${p.Y + 14}" text-anchor="middle">${esc(n.sublabel)}</text>`
            : `<text class="lbl" x="${p.X}" y="${p.Y + 5}" text-anchor="middle">${esc(n.label)}</text>`;
        const laneId = n.lane ?? spec.lanes[0]?.id ?? '';
        const laneReadable = laneLabels[laneId] ?? laneId;
        const aria = `${n.label}, ${kind}${laneReadable ? `, ${laneReadable}` : ''}`;
        const descMarkup = n.detail ? `<desc>${esc(n.detail)}</desc>` : n.sublabel ? `<desc>${esc(n.sublabel)}</desc>` : '';
        return (
            `<g class="node" data-node-id="${esc(n.id)}" data-node-kind="${esc(kind)}" data-lane="${esc(laneId)}" data-label="${esc(n.label)}"${mainSet.has(n.id) ? ' data-main-path="true"' : ''} tabindex="0" role="button" aria-label="${esc(aria)}">` +
            `${descMarkup}${shape}${stepMarkup}${textMarkup}</g>`
        );
    });
}

function renderSummaryCardsSvg(cards: DeclarativeDiagramCard[], y: number, width: number): { markup: string[]; nextY: number } {
    if (cards.length === 0) return { markup: [], nextY: y };
    const cw = 310;
    const ch = 74;
    const perRow = Math.max(1, Math.floor((width - LEFT * 2 + 16) / (cw + 16)));
    const markup = cards.map((c, i) => {
        const x = LEFT + (i % perRow) * (cw + 16);
        const cy = y + Math.floor(i / perRow) * (ch + 16);
        const maxTitle = /[A-Z]{8}/.test(c.title) ? 29 : 32;
        const titleText = c.title.length > maxTitle ? `${c.title.slice(0, maxTitle - 1)}…` : c.title;
        const lines = wrapText(c.body ?? '', 42);
        if (lines.length > 2) lines[1] = `${lines[1]!.slice(0, 41)}…`;
        const bodyLines = lines
            .slice(0, 2)
            .map((ln, j) => `<text class="cb" x="${x + 18}" y="${cy + 44 + j * 16}">${esc(ln)}</text>`)
            .join('');
        const toneAttr = c.tone ? ` data-card-tone="${esc(c.tone)}"` : '';
        return (
            `<g class="card" data-card-id="${esc(c.id)}" data-card-nodes="${esc((c.nodes ?? []).join(' '))}"${toneAttr} tabindex="0" role="button" aria-label="${esc(c.title)}">` +
            (c.body ? `<desc>${esc(c.body)}</desc>` : '') +
            `<rect x="${x}" y="${cy}" width="${cw}" height="${ch}" rx="8" fill="#ffffff" stroke="#d1d9e0"/>` +
            `<rect class="bar" x="${x}" y="${cy}" width="4" height="${ch}" rx="2" fill="#0969da"/>` +
            `<text class="ct" x="${x + 18}" y="${cy + 24}">${esc(titleText)}</text>${bodyLines}</g>`
        );
    });
    return { markup, nextY: y + Math.ceil(cards.length / perRow) * (ch + 16) - 16 };
}

function renderLegendSvg(kind: DeclarativeDiagramSpec['kind'], y: number): string {
    if (kind === 'sequence') {
        return (
            `<g class="legend" transform="translate(${LEFT} ${y})">` +
            `<path d="M0 0H28" stroke="var(--accent)" stroke-width="2.5"/><text x="36" y="4">request / action</text>` +
            `<path d="M150 0H178" stroke="var(--line)" stroke-width="1.5" stroke-dasharray="5 4"/><text x="186" y="4">reply / conditional</text>` +
            `</g>`
        );
    }
    return (
        `<g class="legend" transform="translate(${LEFT} ${y})">` +
        `<path d="M0 0H28" stroke="var(--accent)" stroke-width="2.5"/><text x="36" y="4">main path</text>` +
        `<path d="M120 0H148" stroke="var(--line)" stroke-width="1.5"/><text x="156" y="4">step or branch</text>` +
        `<path d="M270 0H298" stroke="var(--error)" stroke-width="1.5" stroke-dasharray="5 4"/><text x="306" y="4">exception</text>` +
        `</g>`
    );
}

/**
 * Renders a normalized `DeclarativeDiagramSpec` into an SVG string adhering byte-for-byte
 * to the MJ Diagram Data Contract v1.
 */
export function RenderDeclarativeDiagramSvg(spec: DeclarativeDiagramSpec, prefix = 'mjd'): string {
    const layout = ComputeDeclarativeDiagramLayout(spec);
    const mainSet = new Set(spec.mainPath ?? (spec.kind === 'sequence' ? spec.nodes.map((n) => n.id) : []));
    const laneLabels = Object.fromEntries(spec.lanes.map((l) => [l.id, l.label]));
    const out: string[] = [
        ...renderLanesSvg(layout.Lanes, spec.kind === 'sequence'),
        ...(layout.Lifelines ?? []).map((ll) => `<line class="lifeline" x1="${ll.X}" y1="${ll.Y1}" x2="${ll.X}" y2="${ll.Y2}"/>`),
        ...renderEdgesSvg(layout.Edges, prefix, Object.fromEntries(spec.nodes.map((n) => [n.id, n.label]))),
        ...renderNodesSvg(spec, layout.Nodes, mainSet, laneLabels),
        ...(layout.SequenceDots ?? []).map((d) => `<circle class="seq-dot" cx="${d.X}" cy="${d.Y}" r="4"/>`),
    ];

    const cards = spec.cards ?? [];
    const W = Math.max(layout.Width, LEFT * 2 + (cards.length > 0 ? 310 : 0));
    const { markup: cardMarkup, nextY } = renderSummaryCardsSvg(cards, layout.Bottom + 28, W);
    out.push(...cardMarkup);
    const legendY = nextY + 30;
    out.push(renderLegendSvg(spec.kind, legendY));

    const H = legendY + 24;
    const mk = (name: string) =>
        `<marker id="${esc(prefix)}-mk-${name}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path class="mk-${name}" d="M0 0L10 5L0 10z"/></marker>`;

    return (
        `<svg xmlns="http://www.w3.org/2000/svg" class="mjd" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-mj-diagram="${DECLARATIVE_DIAGRAM_CONTRACT_VERSION}" data-mj-kind="${esc(spec.kind)}" role="group" aria-label="${esc(spec.title)}">\n` +
        `<style>${DECLARATIVE_DIAGRAM_CSS}</style><defs>${mk('line')}${mk('accent')}${mk('error')}</defs>\n` +
        `<rect class="bg" x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>\n` +
        `<text class="title" x="${LEFT}" y="38">${esc(spec.title)}</text>\n` +
        (spec.subtitle ? `<text class="subtitle" x="${LEFT}" y="58">${esc(spec.subtitle)}</text>\n` : '') +
        `${out.join('\n')}\n` +
        `</svg>`
    );
}
