/**
 * Pure L0 shared connector geometry resolver for `@memberjunction/whiteboard-core` (§5.7).
 *
 * Guarantees identical `PathD` and final arrowhead tangent between the live Angular board DOM
 * and standalone HTML/SVG exports. Legacy connectors (without `Routing: 'orthogonal'`) keep
 * their existing geometry until explicitly changed; orthogonal card connectors route through
 * `@memberjunction/diagram-core` with clipped bounds, waypoints, and obstacle avoidance.
 */

import type { DiagramSide } from '@memberjunction/diagram-core';
import {
  BuildWhiteboardObstacleRects,
  ClipWhiteboardEndpointToBounds,
  RouteWhiteboardOrthogonalCardConnector,
} from './whiteboard-card-routing.js';
import type {
  WhiteboardBounds,
  WhiteboardConnectorItem,
  WhiteboardConnectorRouting,
  WhiteboardItem,
  WhiteboardPoint,
} from './whiteboard-state.js';

/** Default arrowhead wing length (px) shared by DOM and export rendering. */
export const DEFAULT_WHITEBOARD_ARROWHEAD_LEN_PX = 9; // Matches live board connector chevron size.
/** Half-angle (radians) of the two-stroke connector arrowhead (~26 degrees). */
const ARROWHEAD_SPREAD_RAD = 0.45; // Matches live whiteboard-board.component.ts chevron geometry.

/** Minimal state surface required to resolve connector geometry without circular imports. */
export interface WhiteboardConnectorStateView {
  readonly Items: readonly WhiteboardItem[];
  GetItem(id: string): WhiteboardItem | undefined;
  ItemBounds(item: WhiteboardItem): WhiteboardBounds;
  ResolveEndpoint(conn: WhiteboardConnectorItem, end: 'from' | 'to'): WhiteboardPoint;
}

/** Resolved connector path and arrowhead geometry shared by live DOM and export builders. */
export interface WhiteboardConnectorGeometry {
  Routing: WhiteboardConnectorRouting;
  PathD: string;
  ArrowPathD: string;
  Points: WhiteboardPoint[];
  From: WhiteboardPoint;
  To: WhiteboardPoint;
  PenultimatePoint: WhiteboardPoint;
  EndTangent: WhiteboardPoint;
  Degraded: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function unitTangent(from: WhiteboardPoint, to: WhiteboardPoint): WhiteboardPoint {
  const dx = to.X - from.X;
  const dy = to.Y - from.Y;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) {
    return { X: 1, Y: 0 };
  }
  return { X: round2(dx / len), Y: round2(dy / len) };
}

/**
 * Builds the two-stroke arrowhead path `M ... L ... M ... L ...` aligned strictly to the
 * final segment tangent `penultimate -> tip`. Shared verbatim by DOM and SVG/HTML export.
 */
export function BuildWhiteboardConnectorArrowPath(
  penultimate: WhiteboardPoint,
  tip: WhiteboardPoint,
  headLen: number = DEFAULT_WHITEBOARD_ARROWHEAD_LEN_PX,
): string {
  const angle = Math.atan2(tip.Y - penultimate.Y, tip.X - penultimate.X);
  const x1 = round2(tip.X - headLen * Math.cos(angle - ARROWHEAD_SPREAD_RAD));
  const y1 = round2(tip.Y - headLen * Math.sin(angle - ARROWHEAD_SPREAD_RAD));
  const x2 = round2(tip.X - headLen * Math.cos(angle + ARROWHEAD_SPREAD_RAD));
  const y2 = round2(tip.Y - headLen * Math.sin(angle + ARROWHEAD_SPREAD_RAD));
  const tx = round2(tip.X);
  const ty = round2(tip.Y);
  return `M ${x1} ${y1} L ${tx} ${ty} M ${x2} ${y2} L ${tx} ${ty}`;
}

/** Translates a whiteboard SVG path string (`M`/`L`/`Q` commands) by `(-ox, -oy)` for export coordinates. */
export function TranslateWhiteboardSvgPath(pathD: string, ox: number, oy: number): string {
  if (ox === 0 && oy === 0) {
    return pathD;
  }
  const tokens = pathD.trim().split(/\s+/);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i];
    if (cmd === 'M' || cmd === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      out.push(cmd, String(round2(x - ox)), String(round2(y - oy)));
      i += 3;
    }
    else if (cmd === 'Q') {
      const cx = Number(tokens[i + 1]);
      const cy = Number(tokens[i + 2]);
      const x = Number(tokens[i + 3]);
      const y = Number(tokens[i + 4]);
      out.push(cmd, String(round2(cx - ox)), String(round2(cy - oy)), String(round2(x - ox)), String(round2(y - oy)));
      i += 5;
    }
    else {
      out.push(cmd);
      i += 1;
    }
  }
  return out.join(' ');
}

/**
 * Computes legacy curved quadratic Bézier connector geometry (matching the original live board
 * connector style so existing boards stay unchanged until explicitly switched to `'orthogonal'`).
 */
export function ComputeLegacyCurvedConnectorGeometry(
  from: WhiteboardPoint,
  to: WhiteboardPoint,
): WhiteboardConnectorGeometry {
  const mx = (from.X + to.X) / 2;
  const my = (from.Y + to.Y) / 2;
  const dx = to.X - from.X;
  const dy = to.Y - from.Y;
  const len = Math.hypot(dx, dy) || 1;
  const bend = Math.min(24, len * 0.08);
  const cx = round2(mx - (dy / len) * bend);
  const cy = round2(my + (dx / len) * bend);
  const fx = round2(from.X);
  const fy = round2(from.Y);
  const tx = round2(to.X);
  const ty = round2(to.Y);
  // Tangent at t=1 of quadratic Bézier Q(P0, C, P1) is parallel to (P1 - C).
  const control: WhiteboardPoint = { X: cx, Y: cy };
  const pathD = `M ${fx} ${fy} Q ${cx} ${cy} ${tx} ${ty}`;
  return {
    Routing: 'curved',
    PathD: pathD,
    ArrowPathD: BuildWhiteboardConnectorArrowPath(control, { X: tx, Y: ty }),
    Points: [{ X: fx, Y: fy }, control, { X: tx, Y: ty }],
    From: { X: fx, Y: fy },
    To: { X: tx, Y: ty },
    PenultimatePoint: control,
    EndTangent: unitTangent(control, { X: tx, Y: ty }),
    Degraded: false,
  };
}

/**
 * Resolves clipped endpoints, routing mode, `PathD`, and final arrow tangent for any
 * whiteboard connector.
 *
 * - Detached endpoints (`FromItemID` / `ToItemID` absent or removed) use `FromPoint` / `ToPoint`.
 * - `Routing === 'orthogonal'` routes around sibling box obstacles via `@memberjunction/diagram-core`,
 *   honoring optional user waypoints.
 * - Omitted or `'curved'` routing preserves legacy curved geometry.
 */
export function ComputeWhiteboardConnectorGeometry(
  conn: WhiteboardConnectorItem,
  state: WhiteboardConnectorStateView,
): WhiteboardConnectorGeometry {
  let from = state.ResolveEndpoint(conn, 'from');
  let to = state.ResolveEndpoint(conn, 'to');
  const fromItem = conn.FromItemID ? state.GetItem(conn.FromItemID) : undefined;
  const toItem = conn.ToItemID ? state.GetItem(conn.ToItemID) : undefined;
  const waypoints = Array.isArray(conn.Waypoints)
    ? conn.Waypoints.filter((p) => Number.isFinite(p.X) && Number.isFinite(p.Y))
    : [];

  const fromTarget = waypoints.length > 0 ? waypoints[0] : to;
  const toTarget = waypoints.length > 0 ? waypoints[waypoints.length - 1] : from;

  let fromSide: DiagramSide = 'auto';
  let toSide: DiagramSide = 'auto';

  if (fromItem) {
    const clipped = ClipWhiteboardEndpointToBounds(state.ItemBounds(fromItem), fromTarget);
    from = clipped.Point;
    fromSide = clipped.Side;
  }
  if (toItem) {
    const clipped = ClipWhiteboardEndpointToBounds(state.ItemBounds(toItem), toTarget);
    to = clipped.Point;
    toSide = clipped.Side;
  }

  const routing: WhiteboardConnectorRouting = conn.Routing === 'orthogonal' ? 'orthogonal' : 'curved';
  if (routing !== 'orthogonal') {
    return ComputeLegacyCurvedConnectorGeometry(from, to);
  }

  const obstacles = BuildWhiteboardObstacleRects(state.Items, (item) => state.ItemBounds(item));
  const routed = RouteWhiteboardOrthogonalCardConnector({
    From: from,
    FromSide: fromSide,
    To: to,
    ToSide: toSide,
    Obstacles: obstacles,
    SourceObstacleID: fromItem?.ID,
    TargetObstacleID: toItem?.ID,
    Waypoints: waypoints,
  });

  const endTip = routed.Points[routed.Points.length - 1] ?? to;
  return {
    Routing: 'orthogonal',
    PathD: routed.PathD,
    ArrowPathD: BuildWhiteboardConnectorArrowPath(routed.PenultimatePoint, endTip),
    Points: routed.Points,
    From: routed.Points[0] ?? from,
    To: endTip,
    PenultimatePoint: routed.PenultimatePoint,
    EndTangent: unitTangent(routed.PenultimatePoint, endTip),
    Degraded: routed.Degraded,
  };
}
