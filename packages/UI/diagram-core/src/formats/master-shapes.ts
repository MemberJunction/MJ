/**
 * Drawing package master inheritance, shape-cell parsing, 2D affine transforms,
 * connection point mapping, and stencil classification for `.vsdx` packages (§3.2).
 */
import type { DiagramPoint, DiagramPort, DiagramShapeKind, DiagramSide } from '../types.js';
import { FailFormat, RoundFormatPx, SanitizeImportedColor } from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, type DiagramFormatLimits } from './limits.js';
import { DRAWING_XML_NAMESPACE } from './opc-parts.js';
import { CollectXmlText, FindXmlChild, FindXmlChildren, GetXmlAttribute, type StrictXmlElement } from './xml-reader.js';

export const DRAWING_PX_PER_INCH = 96; // §3.2 standard 96 CSS pixels per drawing inch

export interface DrawingConnectionPoint { Ix: string; Name?: string; X: number; Y: number; DirX?: number; DirY?: number; }
export interface DrawingGeometryRow { Type: string; X: number; Y: number; Relative: boolean; }
export interface DrawingAffineTransform { A: number; B: number; C: number; D: number; E: number; F: number; }

export interface DrawingExpansionBudget {
    MaxConnectionPointsPerShape: number;
    MaxExpandedPorts: number;
    MaxExpandedCells: number;
    MaxExpandedGeometryRows: number;
    ExpandedPorts: number;
    ExpandedCells: number;
    ExpandedGeometryRows: number;
}

export function CreateDrawingExpansionBudget(limits: Readonly<DiagramFormatLimits> = DEFAULT_DIAGRAM_FORMAT_LIMITS): DrawingExpansionBudget {
    return {
        MaxConnectionPointsPerShape: limits.MaxConnectionPointsPerShape,
        MaxExpandedPorts: limits.MaxExpandedPorts,
        MaxExpandedCells: limits.MaxExpandedCells,
        MaxExpandedGeometryRows: limits.MaxExpandedGeometryRows,
        ExpandedPorts: 0,
        ExpandedCells: 0,
        ExpandedGeometryRows: 0,
    };
}

export interface ParsedDrawingShape {
    ID: string;
    Name: string;
    NameU: string;
    Type: 'Shape' | 'Group' | 'Foreign' | 'Guide';
    MasterID?: string;
    MasterShapeID?: string;
    Cells: Map<string, string>;
    ConnectionPoints: DrawingConnectionPoint[];
    GeometryRows: DrawingGeometryRow[];
    HasApproximatedGeometry: boolean;
    HasUnsupportedEffect: boolean;
    Text: string;
    Children: ParsedDrawingShape[];
}

export interface DrawingMasterDefinition {
    ID: string;
    Name: string;
    NameU: string;
    BaseMasterID?: string;
    RootShapes: ParsedDrawingShape[];
    ShapesByID: Map<string, ParsedDrawingShape>;
}

export const IDENTITY_DRAWING_TRANSFORM: Readonly<DrawingAffineTransform> = Object.freeze({ A: 1, B: 0, C: 0, D: 1, E: 0, F: 0 });
const TRANSFORM_EPSILON = 1e-6; // Floating-point tolerance for detecting non-trivial rotation or reflection

const APPROX_GEOM_TYPES: ReadonlySet<string> = new Set(['NURBSTo', 'SplineStart', 'SplineKnot', 'EllipticalArcTo', 'ArcTo']);

export function ParseDrawingShapeElement(
    element: StrictXmlElement,
    maxPathCommands: number,
    depth = 0,
    maxDepth = 64,
    maxConnectionPoints = DEFAULT_DIAGRAM_FORMAT_LIMITS.MaxConnectionPointsPerShape,
): ParsedDrawingShape {
    if (depth > maxDepth) FailFormat('VSDX_SHAPE_DEPTH_EXCEEDED', `Nested shape depth exceeded ${maxDepth}.`, 'vsdx', element.Location);
    const id = GetXmlAttribute(element, 'ID')?.trim() ?? '';
    const name = GetXmlAttribute(element, 'Name')?.trim() ?? '';
    const nameU = GetXmlAttribute(element, 'NameU')?.trim() ?? '';
    const rawType = GetXmlAttribute(element, 'Type')?.trim() ?? 'Shape';
    const type: ParsedDrawingShape['Type'] = rawType === 'Group' || rawType === 'Foreign' || rawType === 'Guide' ? rawType : 'Shape';
    const cells = new Map<string, string>();
    let hasUnsupportedEffect = false;
    for (const c of FindXmlChildren(element, 'Cell', DRAWING_XML_NAMESPACE)) {
        const n = GetXmlAttribute(c, 'N')?.trim(), v = GetXmlAttribute(c, 'V');
        if (n && v !== undefined) {
            cells.set(n, v);
            if ((n === 'ShdwPattern' && Number(v) > 0) || (n === 'FillPattern' && Number(v) >= 25)) hasUnsupportedEffect = true;
        }
    }
    const connectionPoints: DrawingConnectionPoint[] = [];
    const geometryRows: DrawingGeometryRow[] = [];
    let hasApproximatedGeometry = false;
    for (const sec of FindXmlChildren(element, 'Section', DRAWING_XML_NAMESPACE)) {
        const secName = GetXmlAttribute(sec, 'N')?.trim();
        if (secName === 'Connection') {
            for (const row of FindXmlChildren(sec, 'Row', DRAWING_XML_NAMESPACE)) {
                const rc = readRowCells(row);
                const x = parseFiniteNumber(rc.get('X')), y = parseFiniteNumber(rc.get('Y'));
                if (x !== undefined && y !== undefined) {
                    if (connectionPoints.length >= maxConnectionPoints) {
                        FailFormat(
                            'VSDX_CONNECTION_POINT_LIMIT_EXCEEDED',
                            `Shape connection point count exceeded limit (${maxConnectionPoints}).`,
                            'vsdx',
                            row.Location,
                        );
                    }
                    connectionPoints.push({
                        Ix: GetXmlAttribute(row, 'IX')?.trim() ?? String(connectionPoints.length),
                        Name: GetXmlAttribute(row, 'N')?.trim() || undefined,
                        X: x, Y: y, DirX: parseFiniteNumber(rc.get('DirX')), DirY: parseFiniteNumber(rc.get('DirY')),
                    });
                }
            }
        } else if (secName === 'Geometry') {
            for (const row of FindXmlChildren(sec, 'Row', DRAWING_XML_NAMESPACE)) {
                const rowType = GetXmlAttribute(row, 'T')?.trim() ?? '';
                if (!rowType) continue;
                if (geometryRows.length >= maxPathCommands) FailFormat('VSDX_PATH_LIMIT_EXCEEDED', `Shape geometry row count exceeded limit (${maxPathCommands}).`, 'vsdx', row.Location);
                if (APPROX_GEOM_TYPES.has(rowType)) hasApproximatedGeometry = true;
                const rc = readRowCells(row);
                const x = parseFiniteNumber(rc.get('X')), y = parseFiniteNumber(rc.get('Y'));
                if (x !== undefined && y !== undefined) geometryRows.push({ Type: rowType, X: x, Y: y, Relative: rowType.startsWith('Rel') });
            }
        }
    }
    const textEl = FindXmlChild(element, 'Text', DRAWING_XML_NAMESPACE);
    const shapesEl = FindXmlChild(element, 'Shapes', DRAWING_XML_NAMESPACE);
    const children = shapesEl
        ? FindXmlChildren(shapesEl, 'Shape', DRAWING_XML_NAMESPACE).map((c) => ParseDrawingShapeElement(c, maxPathCommands, depth + 1, maxDepth, maxConnectionPoints))
        : [];
    return {
        ID: id, Name: name, NameU: nameU, Type: type,
        MasterID: GetXmlAttribute(element, 'Master')?.trim() || undefined,
        MasterShapeID: GetXmlAttribute(element, 'MasterShape')?.trim() || undefined,
        Cells: cells, ConnectionPoints: connectionPoints, GeometryRows: geometryRows,
        HasApproximatedGeometry: hasApproximatedGeometry, HasUnsupportedEffect: hasUnsupportedEffect,
        Text: textEl ? CollectXmlText(textEl).replace(/\r\n?/g, '\n').trim() : '', Children: children,
    };
}

function readRowCells(row: StrictXmlElement): Map<string, string> {
    const map = new Map<string, string>();
    for (const c of FindXmlChildren(row, 'Cell', DRAWING_XML_NAMESPACE)) {
        const n = GetXmlAttribute(c, 'N')?.trim(), v = GetXmlAttribute(c, 'V');
        if (n && v !== undefined) map.set(n, v);
    }
    return map;
}

export function IndexMasterShapes(rootShapes: readonly ParsedDrawingShape[]): Map<string, ParsedDrawingShape> {
    const map = new Map<string, ParsedDrawingShape>();
    const stack = [...rootShapes];
    while (stack.length > 0) {
        const s = stack.pop()!;
        if (s.ID) map.set(s.ID, s);
        for (const c of s.Children) stack.push(c);
    }
    return map;
}

function chargeDirectShapeBudget(shape: ParsedDrawingShape, budget: DrawingExpansionBudget | undefined): void {
    if (!budget) return;
    if (shape.ConnectionPoints.length > budget.MaxConnectionPointsPerShape) {
        FailFormat('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED', `Shape '${shape.ID}' connection point count (${shape.ConnectionPoints.length}) exceeded limit (${budget.MaxConnectionPointsPerShape}).`, 'vsdx');
    }
    if (budget.ExpandedPorts + shape.ConnectionPoints.length > budget.MaxExpandedPorts) {
        FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded connection port count exceeded import budget (${budget.MaxExpandedPorts}).`, 'vsdx');
    }
    if (budget.ExpandedCells + shape.Cells.size > budget.MaxExpandedCells) {
        FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded shape cell count exceeded import budget (${budget.MaxExpandedCells}).`, 'vsdx');
    }
    if (budget.ExpandedGeometryRows + shape.GeometryRows.length > budget.MaxExpandedGeometryRows) {
        FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded shape geometry row count exceeded import budget (${budget.MaxExpandedGeometryRows}).`, 'vsdx');
    }
    budget.ExpandedPorts += shape.ConnectionPoints.length;
    budget.ExpandedCells += shape.Cells.size;
    budget.ExpandedGeometryRows += shape.GeometryRows.length;
}

function precheckMasterLayersBudget(layers: readonly ParsedDrawingShape[], budget: DrawingExpansionBudget | undefined): void {
    if (!budget) return;
    let effectiveGeomCount = 0;
    for (const layer of layers) {
        if (layer.GeometryRows.length > 0) effectiveGeomCount = layer.GeometryRows.length;
        if (layer.ConnectionPoints.length > budget.MaxConnectionPointsPerShape) {
            FailFormat('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED', `Master shape connection point count (${layer.ConnectionPoints.length}) exceeded per-shape limit (${budget.MaxConnectionPointsPerShape}).`, 'vsdx');
        }
        if (budget.ExpandedPorts + layer.ConnectionPoints.length > budget.MaxExpandedPorts) {
            FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Master port expansion exceeded import budget (${budget.MaxExpandedPorts}).`, 'vsdx');
        }
        if (budget.ExpandedCells + layer.Cells.size > budget.MaxExpandedCells) {
            FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Master cell expansion exceeded import budget (${budget.MaxExpandedCells}).`, 'vsdx');
        }
    }
    if (budget.ExpandedGeometryRows + effectiveGeomCount > budget.MaxExpandedGeometryRows) {
        FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Master geometry expansion exceeded import budget (${budget.MaxExpandedGeometryRows}).`, 'vsdx');
    }
}

export function ResolveShapeWithMaster(
    shape: ParsedDrawingShape,
    masters: ReadonlyMap<string, DrawingMasterDefinition>,
    maxDepth: number,
    inheritedMasterId?: string,
    budget?: DrawingExpansionBudget,
): { Resolved: ParsedDrawingShape; MasterName: string } {
    const effectiveMasterId = shape.MasterID ?? inheritedMasterId;
    if (!effectiveMasterId) {
        chargeDirectShapeBudget(shape, budget);
        return { Resolved: shape, MasterName: '' };
    }
    const chain: ParsedDrawingShape[] = [];
    const visited = new Set<string>();
    let curMasterId: string | undefined = effectiveMasterId;
    let curShapeId: string | undefined = shape.MasterShapeID;
    let masterName = '';
    while (curMasterId) {
        if (visited.has(curMasterId)) FailFormat('VSDX_MASTER_CYCLE', `Cyclic master inheritance detected at Master='${curMasterId}'.`, 'vsdx');
        if (visited.size >= maxDepth) FailFormat('VSDX_MASTER_DEPTH_EXCEEDED', `Master inheritance chain exceeded limit (${maxDepth}).`, 'vsdx');
        visited.add(curMasterId);
        const master = masters.get(curMasterId);
        if (!master) break;
        if (!masterName) masterName = master.NameU || master.Name;
        const mShape = curShapeId ? master.ShapesByID.get(curShapeId) : master.RootShapes[0];
        if (mShape) { chain.push(mShape); curMasterId = mShape.MasterID ?? master.BaseMasterID; curShapeId = mShape.MasterShapeID; }
        else { curMasterId = master.BaseMasterID; curShapeId = undefined; }
    }
    if (chain.length === 0) {
        chargeDirectShapeBudget(shape, budget);
        return { Resolved: shape, MasterName: masterName };
    }
    const layers = [...chain.reverse(), shape];
    precheckMasterLayersBudget(layers, budget);
    const mergedCells = new Map<string, string>();
    const connByIx = new Map<string, DrawingConnectionPoint>();
    let mergedGeom: DrawingGeometryRow[] = [], mergedText = '', hasApprox = false, hasEffect = false;
    for (const layer of layers) {
        for (const [k, v] of layer.Cells.entries()) {
            if (budget && !mergedCells.has(k) && budget.ExpandedCells + mergedCells.size + 1 > budget.MaxExpandedCells) {
                FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded shape cell count exceeded import budget (${budget.MaxExpandedCells}).`, 'vsdx');
            }
            mergedCells.set(k, v);
        }
        for (const cp of layer.ConnectionPoints) {
            if (budget && !connByIx.has(cp.Ix)) {
                if (connByIx.size + 1 > budget.MaxConnectionPointsPerShape) {
                    FailFormat('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED', `Merged shape connection point count exceeded limit (${budget.MaxConnectionPointsPerShape}).`, 'vsdx');
                }
                if (budget.ExpandedPorts + connByIx.size + 1 > budget.MaxExpandedPorts) {
                    FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded connection port count exceeded import budget (${budget.MaxExpandedPorts}).`, 'vsdx');
                }
            }
            connByIx.set(cp.Ix, cp);
        }
        if (layer.GeometryRows.length > 0) mergedGeom = layer.GeometryRows;
        if (layer.Text) mergedText = layer.Text;
        hasApprox ||= layer.HasApproximatedGeometry;
        hasEffect ||= layer.HasUnsupportedEffect;
    }
    if (budget) {
        budget.ExpandedCells += mergedCells.size;
        budget.ExpandedPorts += connByIx.size;
        budget.ExpandedGeometryRows += mergedGeom.length;
    }
    return {
        Resolved: {
            ...shape, MasterID: effectiveMasterId, Cells: mergedCells, ConnectionPoints: [...connByIx.values()],
            GeometryRows: mergedGeom, HasApproximatedGeometry: hasApprox, HasUnsupportedEffect: hasEffect, Text: mergedText,
        },
        MasterName: masterName,
    };
}

export function ReadDrawingNumericCell(cells: ReadonlyMap<string, string>, name: string, fallback = 0): number {
    return parseFiniteNumber(cells.get(name)) ?? fallback;
}

function parseFiniteNumber(raw: string | undefined): number | undefined {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
}

export function ComposeShapeLocalTransform(parent: Readonly<DrawingAffineTransform>, cells: ReadonlyMap<string, string>): DrawingAffineTransform {
    const w = Math.max(0.01, ReadDrawingNumericCell(cells, 'Width', 1));
    const h = Math.max(0.01, ReadDrawingNumericCell(cells, 'Height', 0.5));
    const pinX = ReadDrawingNumericCell(cells, 'PinX', w / 2), pinY = ReadDrawingNumericCell(cells, 'PinY', h / 2);
    const locPinX = ReadDrawingNumericCell(cells, 'LocPinX', w / 2), locPinY = ReadDrawingNumericCell(cells, 'LocPinY', h / 2);
    const angle = ReadDrawingNumericCell(cells, 'Angle', 0);
    const flipX = ReadDrawingNumericCell(cells, 'FlipX', 0) !== 0 ? -1 : 1;
    const flipY = ReadDrawingNumericCell(cells, 'FlipY', 0) !== 0 ? -1 : 1;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const a = cos * flipX, b = sin * flipX, c = -sin * flipY, d = cos * flipY;
    const e = pinX - (a * locPinX + c * locPinY), f = pinY - (b * locPinX + d * locPinY);
    return {
        A: parent.A * a + parent.C * b, B: parent.B * a + parent.D * b,
        C: parent.A * c + parent.C * d, D: parent.B * c + parent.D * d,
        E: parent.A * e + parent.C * f + parent.E, F: parent.B * e + parent.D * f + parent.F,
    };
}

/** Returns true when a composed 2D affine transform includes rotation, shear, or horizontal/vertical reflection. */
export function HasDrawingRotationOrFlip(t: Readonly<DrawingAffineTransform>): boolean {
    return (
        Math.abs(t.B) > TRANSFORM_EPSILON ||
        Math.abs(t.C) > TRANSFORM_EPSILON ||
        t.A < -TRANSFORM_EPSILON ||
        t.D < -TRANSFORM_EPSILON
    );
}

export function ApplyDrawingTransform(t: Readonly<DrawingAffineTransform>, x: number, y: number): DiagramPoint {
    return { X: t.A * x + t.C * y + t.E, Y: t.B * x + t.D * y + t.F };
}

export function DrawingInchesToCanvasPoint(xInches: number, yInches: number, pageHeightInches: number): DiagramPoint {
    return { X: RoundFormatPx(xInches * DRAWING_PX_PER_INCH), Y: RoundFormatPx((pageHeightInches - yInches) * DRAWING_PX_PER_INCH) };
}

export function ComputeShapeCanvasRect(t: Readonly<DrawingAffineTransform>, wIn: number, hIn: number, pageHIn: number): { X: number; Y: number; Width: number; Height: number } {
    const corners = [
        ApplyDrawingTransform(t, 0, 0), ApplyDrawingTransform(t, wIn, 0),
        ApplyDrawingTransform(t, wIn, hIn), ApplyDrawingTransform(t, 0, hIn),
    ].map((pt) => DrawingInchesToCanvasPoint(pt.X, pt.Y, pageHIn));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of corners) {
        if (c.X < minX) minX = c.X;
        if (c.Y < minY) minY = c.Y;
        if (c.X > maxX) maxX = c.X;
        if (c.Y > maxY) maxY = c.Y;
    }
    return { X: RoundFormatPx(minX), Y: RoundFormatPx(minY), Width: Math.max(1, RoundFormatPx(maxX - minX)), Height: Math.max(1, RoundFormatPx(maxY - minY)) };
}

export function BuildPortsFromConnectionPoints(
    nodeId: string,
    points: readonly DrawingConnectionPoint[],
    wIn: number,
    hIn: number,
    transform?: Readonly<DrawingAffineTransform>,
    pageHeightInches?: number,
    canvasRect?: Readonly<{ X: number; Y: number; Width: number; Height: number }>,
): DiagramPort[] {
    const safeW = Math.max(0.01, wIn), safeH = Math.max(0.01, hIn);
    const useTransformed = Boolean(transform && pageHeightInches !== undefined && canvasRect && canvasRect.Width > 0 && canvasRect.Height > 0);
    return points.map((pt) => {
        let rx: number;
        let ry: number;
        if (useTransformed) {
            const pagePt = ApplyDrawingTransform(transform!, pt.X, pt.Y);
            const canvasPt = DrawingInchesToCanvasPoint(pagePt.X, pagePt.Y, pageHeightInches!);
            rx = clamp01((canvasPt.X - canvasRect!.X) / canvasRect!.Width);
            ry = clamp01((canvasPt.Y - canvasRect!.Y) / canvasRect!.Height);
        } else {
            rx = clamp01(pt.X / safeW);
            ry = clamp01(1 - pt.Y / safeH);
        }
        const min = Math.min(rx, 1 - rx, ry, 1 - ry);
        const side: DiagramSide = min === rx ? 'left' : min === 1 - rx ? 'right' : min === ry ? 'top' : 'bottom';
        return {
            ID: `${nodeId}-conn-${pt.Ix}`, Direction: 'both', Side: side,
            OffsetRatio: RoundFormatPx(side === 'left' || side === 'right' ? ry : rx),
            ...(pt.Name ? { Label: pt.Name } : {}),
        };
    });
}

function clamp01(n: number): number { return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5; }

const KIND_PATTERNS: ReadonlyArray<[RegExp, DiagramShapeKind]> = [
    [/\b(?:off-page|page-reference)\b/, 'page-reference'],
    [/\b(?:decision|diamond|gateway|branch)\b/, 'decision'],
    [/\b(?:start|end|terminator|terminal|pill)\b/, 'start-end'],
    [/\b(?:database|cylinder|datastore|storage)\b/, 'database'],
    [/\b(?:subprocess|sub-process|predefined)\b/, 'subprocess'],
    [/\b(?:parallelogram|data|input\/output)\b/, 'data'],
    [/\b(?:document|report|page)\b/, 'document'],
    [/\b(?:actor|person|user|role)\b/, 'actor'],
    [/\b(?:manual|trapezoid)\b/, 'manual-operation'],
    [/\b(?:callout|annotation)\b/, 'callout'],
    [/\b(?:sticky)\b/, 'sticky'],
    [/\b(?:note)\b/, 'note'],
    [/\b(?:lifeline|participant)\b/, 'lifeline'],
    [/\b(?:table|entity|class)\b/, 'table'],
    [/\b(?:swimlane|lane|pool)\b/, 'swimlane'],
    [/\b(?:group|container|phase)\b/, 'group'],
];

/** Classifies a shape stencil from its master name first, falling back to NameU only when unmastered (never label-derived Name). */
export function ClassifyDrawingShapeKind(shape: ParsedDrawingShape, masterName: string): DiagramShapeKind {
    const primary = masterName.trim();
    const token = (primary || shape.NameU.trim()).toLowerCase();
    if (!token) return 'process';
    return KIND_PATTERNS.find(([re]) => re.test(token))?.[1] ?? 'process';
}

export function ReadSafeDrawingColor(cells: ReadonlyMap<string, string>, cellName: string): string | undefined {
    const raw = cells.get(cellName)?.trim();
    return !raw || /^\d+$/.test(raw) || raw.toUpperCase() === 'THEMEGUARD' ? undefined : SanitizeImportedColor(raw);
}
