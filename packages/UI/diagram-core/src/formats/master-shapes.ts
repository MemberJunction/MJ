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

export interface DrawingConnectionPoint { Ix: string; Name?: string; X?: number; Y?: number; DirX?: number; DirY?: number; Deleted?: boolean; }
export interface DrawingGeometryRow { SectionIx?: string; Ix?: string; Type?: string; X?: number; Y?: number; Relative?: boolean; Deleted?: boolean; }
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
    DeletedConnectionSection?: boolean;
    DeletedGeometrySections?: string[];
    UnresolvedConnectionCount?: number;
    UnresolvedGeometryCount?: number;
    HasApproximatedGeometry: boolean;
    HasUnsupportedEffect: boolean;
    Deleted?: boolean;
    HasText?: boolean;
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
    const rawDel = GetXmlAttribute(element, 'Del')?.trim();
    const deleted = rawDel === '1' ? true : rawDel === '0' ? false : undefined;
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
    let deletedConnectionSection = false;
    const deletedGeometrySections: string[] = [];
    let hasApproximatedGeometry = false;
    let geomSecSeq = 0;
    for (const sec of FindXmlChildren(element, 'Section', DRAWING_XML_NAMESPACE)) {
        const secName = GetXmlAttribute(sec, 'N')?.trim();
        const secDeleted = GetXmlAttribute(sec, 'Del')?.trim() === '1';
        if (secName === 'Connection') {
            if (secDeleted) {
                deletedConnectionSection = true;
                continue;
            }
            let connRowSeq = 0;
            for (const row of FindXmlChildren(sec, 'Row', DRAWING_XML_NAMESPACE)) {
                if (connectionPoints.length >= maxConnectionPoints) {
                    FailFormat(
                        'VSDX_CONNECTION_POINT_LIMIT_EXCEEDED',
                        `Shape connection point count exceeded limit (${maxConnectionPoints}).`,
                        'vsdx',
                        row.Location,
                    );
                }
                const ix = GetXmlAttribute(row, 'IX')?.trim() ?? String(connRowSeq);
                connRowSeq++;
                const deleted = GetXmlAttribute(row, 'Del')?.trim() === '1';
                const rc = readRowCells(row);
                const x = parseFiniteNumber(rc.get('X'));
                const y = parseFiniteNumber(rc.get('Y'));
                const dirX = parseFiniteNumber(rc.get('DirX'));
                const dirY = parseFiniteNumber(rc.get('DirY'));
                const rowName = GetXmlAttribute(row, 'N')?.trim() || undefined;
                connectionPoints.push({
                    Ix: ix,
                    ...(rowName ? { Name: rowName } : {}),
                    ...(x !== undefined ? { X: x } : {}),
                    ...(y !== undefined ? { Y: y } : {}),
                    ...(dirX !== undefined ? { DirX: dirX } : {}),
                    ...(dirY !== undefined ? { DirY: dirY } : {}),
                    ...(deleted ? { Deleted: true } : {}),
                });
            }
        } else if (secName === 'Geometry') {
            const secIx = GetXmlAttribute(sec, 'IX')?.trim() ?? String(geomSecSeq);
            geomSecSeq++;
            if (secDeleted) {
                deletedGeometrySections.push(secIx);
                continue;
            }
            let geomRowSeq = 1;
            for (const row of FindXmlChildren(sec, 'Row', DRAWING_XML_NAMESPACE)) {
                if (geometryRows.length >= maxPathCommands) {
                    FailFormat('VSDX_PATH_LIMIT_EXCEEDED', `Shape geometry row count exceeded limit (${maxPathCommands}).`, 'vsdx', row.Location);
                }
                const ix = GetXmlAttribute(row, 'IX')?.trim() ?? String(geomRowSeq);
                geomRowSeq++;
                const deleted = GetXmlAttribute(row, 'Del')?.trim() === '1';
                const rowType = GetXmlAttribute(row, 'T')?.trim() || undefined;
                if (rowType && APPROX_GEOM_TYPES.has(rowType)) hasApproximatedGeometry = true;
                const rc = readRowCells(row);
                const x = parseFiniteNumber(rc.get('X'));
                const y = parseFiniteNumber(rc.get('Y'));
                geometryRows.push({
                    SectionIx: secIx,
                    Ix: ix,
                    ...(rowType ? { Type: rowType, Relative: rowType.startsWith('Rel') } : {}),
                    ...(x !== undefined ? { X: x } : {}),
                    ...(y !== undefined ? { Y: y } : {}),
                    ...(deleted ? { Deleted: true } : {}),
                });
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
        ...(deletedConnectionSection ? { DeletedConnectionSection: true } : {}),
        ...(deletedGeometrySections.length > 0 ? { DeletedGeometrySections: deletedGeometrySections } : {}),
        HasApproximatedGeometry: hasApproximatedGeometry, HasUnsupportedEffect: hasUnsupportedEffect,
        ...(deleted !== undefined ? { Deleted: deleted } : {}),
        ...(textEl ? { HasText: true } : {}),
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

function compareDrawingIx(a: string, b: string): number {
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a < b ? -1 : a > b ? 1 : 0;
}

function precheckMasterLayersBudget(layers: readonly ParsedDrawingShape[], budget: DrawingExpansionBudget | undefined): void {
    if (!budget) return;
    for (const layer of layers) {
        const activeConns = layer.ConnectionPoints.filter((cp) => !cp.Deleted).length;
        if (activeConns > budget.MaxConnectionPointsPerShape) {
            FailFormat('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED', `Master shape connection point count (${activeConns}) exceeded per-shape limit (${budget.MaxConnectionPointsPerShape}).`, 'vsdx');
        }
        if (budget.ExpandedPorts + activeConns > budget.MaxExpandedPorts) {
            FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Master port expansion exceeded import budget (${budget.MaxExpandedPorts}).`, 'vsdx');
        }
        if (budget.ExpandedCells + layer.Cells.size > budget.MaxExpandedCells) {
            FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Master cell expansion exceeded import budget (${budget.MaxExpandedCells}).`, 'vsdx');
        }
    }
}

function mergeShapeLayers(
    layers: readonly ParsedDrawingShape[],
    baseShape: ParsedDrawingShape,
    effectiveMasterId: string | undefined,
    budget: DrawingExpansionBudget | undefined,
): ParsedDrawingShape {
    precheckMasterLayersBudget(layers, budget);
    const mergedCells = new Map<string, string>();
    const connByIx = new Map<string, DrawingConnectionPoint>();
    const geomBySection = new Map<string, Map<string, DrawingGeometryRow>>();
    let totalGeomCount = 0;
    let mergedText = '', hasText = false, hasEffect = false;
    let mergedDeleted: boolean | undefined;

    for (const layer of layers) {
        if (layer.Deleted !== undefined) mergedDeleted = layer.Deleted;
        for (const [k, v] of layer.Cells.entries()) {
            if (budget && !mergedCells.has(k) && budget.ExpandedCells + mergedCells.size + 1 > budget.MaxExpandedCells) {
                FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded shape cell count exceeded import budget (${budget.MaxExpandedCells}).`, 'vsdx');
            }
            mergedCells.set(k, v);
        }
        if (layer.DeletedConnectionSection) connByIx.clear();
        for (const cp of layer.ConnectionPoints) {
            if (cp.Deleted) {
                connByIx.delete(cp.Ix);
                continue;
            }
            const prev = connByIx.get(cp.Ix);
            if (budget && !prev) {
                if (connByIx.size + 1 > budget.MaxConnectionPointsPerShape) {
                    FailFormat('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED', `Merged shape connection point count exceeded limit (${budget.MaxConnectionPointsPerShape}).`, 'vsdx');
                }
                if (budget.ExpandedPorts + connByIx.size + 1 > budget.MaxExpandedPorts) {
                    FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded connection port count exceeded import budget (${budget.MaxExpandedPorts}).`, 'vsdx');
                }
            }
            connByIx.set(cp.Ix, {
                Ix: cp.Ix,
                ...(cp.Name ?? prev?.Name ? { Name: cp.Name ?? prev?.Name } : {}),
                ...(cp.X !== undefined ? { X: cp.X } : prev?.X !== undefined ? { X: prev.X } : {}),
                ...(cp.Y !== undefined ? { Y: cp.Y } : prev?.Y !== undefined ? { Y: prev.Y } : {}),
                ...(cp.DirX !== undefined ? { DirX: cp.DirX } : prev?.DirX !== undefined ? { DirX: prev.DirX } : {}),
                ...(cp.DirY !== undefined ? { DirY: cp.DirY } : prev?.DirY !== undefined ? { DirY: prev.DirY } : {}),
            });
        }
        for (const delSec of layer.DeletedGeometrySections ?? []) {
            const existingSec = geomBySection.get(delSec);
            if (existingSec) {
                totalGeomCount -= existingSec.size;
                geomBySection.delete(delSec);
            }
        }
        let fallbackRowIdx = 1;
        for (const row of layer.GeometryRows) {
            const secIx = row.SectionIx ?? '0';
            const rowIx = row.Ix ?? String(fallbackRowIdx++);
            if (row.Deleted) {
                const existingSec = geomBySection.get(secIx);
                if (existingSec?.delete(rowIx)) totalGeomCount--;
                continue;
            }
            let secMap = geomBySection.get(secIx);
            if (!secMap) {
                secMap = new Map<string, DrawingGeometryRow>();
                geomBySection.set(secIx, secMap);
            }
            const prev = secMap.get(rowIx);
            if (!prev) {
                if (budget && budget.ExpandedGeometryRows + totalGeomCount + 1 > budget.MaxExpandedGeometryRows) {
                    FailFormat('VSDX_EXPANSION_BUDGET_EXCEEDED', `Expanded shape geometry row count exceeded import budget (${budget.MaxExpandedGeometryRows}).`, 'vsdx');
                }
                totalGeomCount++;
            }
            const mergedType = row.Type ?? prev?.Type;
            const mergedRel = row.Type !== undefined ? row.Type.startsWith('Rel') : (row.Relative ?? prev?.Relative ?? false);
            secMap.set(rowIx, {
                SectionIx: secIx,
                Ix: rowIx,
                ...(mergedType ? { Type: mergedType } : {}),
                Relative: mergedRel,
                ...(row.X !== undefined ? { X: row.X } : prev?.X !== undefined ? { X: prev.X } : {}),
                ...(row.Y !== undefined ? { Y: row.Y } : prev?.Y !== undefined ? { Y: prev.Y } : {}),
            });
        }
        if (layer.HasText) {
            mergedText = layer.Text;
            hasText = true;
        } else if (layer.Text) {
            mergedText = layer.Text;
            hasText = true;
        }
        hasEffect ||= layer.HasUnsupportedEffect;
    }

    const resolvedConnections: DrawingConnectionPoint[] = [];
    let unresolvedConnCount = 0;
    const sortedConnKeys = [...connByIx.keys()].sort(compareDrawingIx);
    for (const key of sortedConnKeys) {
        const pt = connByIx.get(key)!;
        if (pt.X !== undefined && pt.Y !== undefined) resolvedConnections.push(pt);
        else unresolvedConnCount++;
    }

    const mergedGeom: DrawingGeometryRow[] = [];
    let unresolvedGeomCount = 0;
    let hasApprox = false;
    const sortedSections = [...geomBySection.keys()].sort(compareDrawingIx);
    for (const secIx of sortedSections) {
        const secMap = geomBySection.get(secIx)!;
        const sortedRows = [...secMap.keys()].sort(compareDrawingIx);
        for (const rowIx of sortedRows) {
            const row = secMap.get(rowIx)!;
            if (row.Type && APPROX_GEOM_TYPES.has(row.Type)) hasApprox = true;
            if (row.X === undefined || row.Y === undefined) unresolvedGeomCount++;
            mergedGeom.push(row);
        }
    }

    if (budget) {
        budget.ExpandedCells += mergedCells.size;
        budget.ExpandedPorts += resolvedConnections.length;
        budget.ExpandedGeometryRows += mergedGeom.length;
    }
    return {
        ...baseShape,
        ...(effectiveMasterId ? { MasterID: effectiveMasterId } : {}),
        Cells: mergedCells,
        ConnectionPoints: resolvedConnections,
        GeometryRows: mergedGeom,
        ...(unresolvedConnCount > 0 ? { UnresolvedConnectionCount: unresolvedConnCount } : {}),
        ...(unresolvedGeomCount > 0 ? { UnresolvedGeometryCount: unresolvedGeomCount } : {}),
        HasApproximatedGeometry: hasApprox,
        HasUnsupportedEffect: hasEffect,
        ...(mergedDeleted !== undefined ? { Deleted: mergedDeleted } : {}),
        ...(hasText ? { HasText: true } : {}),
        Text: mergedText,
    };
}

export function ResolveShapeWithMaster(
    shape: ParsedDrawingShape,
    masters: ReadonlyMap<string, DrawingMasterDefinition>,
    maxDepth: number,
    inheritedMasterId?: string,
    budget?: DrawingExpansionBudget,
): { Resolved: ParsedDrawingShape; MasterName: string } {
    const hasOwnMaster = Boolean(shape.MasterID);
    const effectiveMasterId = hasOwnMaster ? shape.MasterID : (shape.MasterShapeID ? inheritedMasterId : undefined);
    if (!effectiveMasterId) {
        return { Resolved: mergeShapeLayers([shape], shape, undefined, budget), MasterName: '' };
    }
    const chain: ParsedDrawingShape[] = [];
    const visited = new Set<string>();
    let curMasterId: string | undefined = effectiveMasterId;
    let curShapeId: string | undefined = shape.MasterShapeID;
    let allowRootFallback = hasOwnMaster;
    let masterName = '';
    while (curMasterId) {
        if (visited.has(curMasterId)) FailFormat('VSDX_MASTER_CYCLE', `Cyclic master inheritance detected at Master='${curMasterId}'.`, 'vsdx');
        if (visited.size >= maxDepth) FailFormat('VSDX_MASTER_DEPTH_EXCEEDED', `Master inheritance chain exceeded limit (${maxDepth}).`, 'vsdx');
        visited.add(curMasterId);
        const master = masters.get(curMasterId);
        if (!master) break;
        const mShape = curShapeId ? master.ShapesByID.get(curShapeId) : allowRootFallback ? master.RootShapes[0] : undefined;
        if (mShape) {
            if (!masterName) masterName = hasOwnMaster ? (master.NameU || master.Name) : (mShape.NameU || mShape.Name);
            chain.push(mShape);
            curMasterId = mShape.MasterID ?? master.BaseMasterID;
            curShapeId = mShape.MasterShapeID;
            allowRootFallback = Boolean(mShape.MasterID) || allowRootFallback;
        } else {
            if (!masterName && hasOwnMaster) masterName = master.NameU || master.Name;
            curMasterId = master.BaseMasterID;
        }
    }
    if (chain.length === 0) {
        return { Resolved: mergeShapeLayers([shape], shape, hasOwnMaster ? effectiveMasterId : undefined, budget), MasterName: masterName };
    }
    const layers = [...chain.reverse(), shape];
    return {
        Resolved: mergeShapeLayers(layers, shape, effectiveMasterId, budget),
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

/** Composes a 1-D connector's local pin/locpin/flip/rotation affine transform with its parent transform. */
export function ComposeConnectorLocalTransform(
    parent: Readonly<DrawingAffineTransform>,
    cells: ReadonlyMap<string, string>,
): { Transform: DrawingAffineTransform; Width: number; Height: number } {
    const beginX = ReadDrawingNumericCell(cells, 'BeginX', 0);
    const beginY = ReadDrawingNumericCell(cells, 'BeginY', 0);
    const endX = ReadDrawingNumericCell(cells, 'EndX', beginX);
    const endY = ReadDrawingNumericCell(cells, 'EndY', beginY);
    const w = parseFiniteNumber(cells.get('Width')) ?? (endX - beginX);
    const h = parseFiniteNumber(cells.get('Height')) ?? (endY - beginY);
    const pinX = parseFiniteNumber(cells.get('PinX')) ?? (beginX + endX) / 2;
    const pinY = parseFiniteNumber(cells.get('PinY')) ?? (beginY + endY) / 2;
    const locPinX = parseFiniteNumber(cells.get('LocPinX')) ?? w / 2;
    const locPinY = parseFiniteNumber(cells.get('LocPinY')) ?? h / 2;
    const angle = ReadDrawingNumericCell(cells, 'Angle', 0);
    const flipX = ReadDrawingNumericCell(cells, 'FlipX', 0) !== 0 ? -1 : 1;
    const flipY = ReadDrawingNumericCell(cells, 'FlipY', 0) !== 0 ? -1 : 1;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const a = cos * flipX, b = sin * flipX, c = -sin * flipY, d = cos * flipY;
    const e = pinX - (a * locPinX + c * locPinY), f = pinY - (b * locPinX + d * locPinY);
    return {
        Transform: {
            A: parent.A * a + parent.C * b, B: parent.B * a + parent.D * b,
            C: parent.A * c + parent.C * d, D: parent.B * c + parent.D * d,
            E: parent.A * e + parent.C * f + parent.E, F: parent.B * e + parent.D * f + parent.F,
        },
        Width: w,
        Height: h,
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
    const out: DiagramPort[] = [];
    for (const pt of points) {
        if (pt.X === undefined || pt.Y === undefined) continue;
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
        out.push({
            ID: `${nodeId}-conn-${pt.Ix}`, Direction: 'both', Side: side,
            OffsetRatio: RoundFormatPx(side === 'left' || side === 'right' ? ry : rx),
            ...(pt.Name ? { Label: pt.Name } : {}),
        });
    }
    return out;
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

const PLAIN_PROCESS_STENCIL_RE = /\b(?:process|rectangle|rect|square|box|sheet)\b/;
const RECT_VERTEX_EPSILON = 1e-4; // Tolerance matching closed polygon endpoints and axis-aligned corners

export interface ClassifiedDrawingShapeKind {
    Kind: DiagramShapeKind;
    Unsupported: boolean;
    SourceStencil?: string;
}

/** Classifies a shape stencil from its master name first, falling back to NameU only when unmastered (never label-derived Name). */
export function ClassifyDrawingShapeKind(shape: ParsedDrawingShape, masterName: string): ClassifiedDrawingShapeKind {
    const primary = masterName.trim();
    const source = primary || shape.NameU.trim();
    if (!source) {
        if (hasNonRectangularGeometry(shape.GeometryRows)) {
            return { Kind: 'process', Unsupported: true, SourceStencil: shape.Name || 'unnamed' };
        }
        return { Kind: 'process', Unsupported: false };
    }
    const token = source.toLowerCase();
    const matched = KIND_PATTERNS.find(([re]) => re.test(token));
    if (matched) return { Kind: matched[1], Unsupported: false };
    if (PLAIN_PROCESS_STENCIL_RE.test(token)) return { Kind: 'process', Unsupported: false };
    return { Kind: 'process', Unsupported: true, SourceStencil: source };
}

function hasNonRectangularGeometry(rows: readonly DrawingGeometryRow[]): boolean {
    if (rows.length === 0) return false;
    const primarySection = rows[0]!.SectionIx ?? '0';
    const points: Array<{ X: number; Y: number }> = [];
    for (const row of rows) {
        if ((row.SectionIx ?? '0') !== primarySection) continue;
        if (row.X === undefined || row.Y === undefined) continue;
        const prev = points[points.length - 1];
        if (prev && Math.abs(prev.X - row.X) <= RECT_VERTEX_EPSILON && Math.abs(prev.Y - row.Y) <= RECT_VERTEX_EPSILON) continue;
        points.push({ X: row.X, Y: row.Y });
    }
    if (points.length > 1) {
        const first = points[0]!, last = points[points.length - 1]!;
        if (Math.abs(first.X - last.X) <= RECT_VERTEX_EPSILON && Math.abs(first.Y - last.Y) <= RECT_VERTEX_EPSILON) {
            points.pop();
        }
    }
    if (points.length < 3) return false;
    if (points.length !== 4) return true;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const pt of points) {
        if (!xs.some((v) => Math.abs(v - pt.X) <= RECT_VERTEX_EPSILON)) xs.push(pt.X);
        if (!ys.some((v) => Math.abs(v - pt.Y) <= RECT_VERTEX_EPSILON)) ys.push(pt.Y);
    }
    return xs.length !== 2 || ys.length !== 2;
}

export function ReadSafeDrawingColor(cells: ReadonlyMap<string, string>, cellName: string): string | undefined {
    const raw = cells.get(cellName)?.trim();
    return !raw || /^\d+$/.test(raw) || raw.toUpperCase() === 'THEMEGUARD' ? undefined : SanitizeImportedColor(raw);
}
