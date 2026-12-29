/**
 * Multi-format ERD export utilities powered by `@memberjunction/diagram-core`,
 * `@memberjunction/diagram-core/formats`, and `@memberjunction/diagram-core/dom` (§5.5).
 *
 * Supports `.vsdx`, `.drawio`, Mermaid `erDiagram`, standalone concrete-palette SVG,
 * browser Canvas 2D PNG, and native JSON — always projecting strictly through authorized
 * fields so forbidden fields are omitted from every output format.
 */
import {
    BuildDiagramMarkerGeometry,
    BuildDiagramScene,
    BuildRoundedRectPath,
    BuildTopRoundedRectPath,
    CanonicalDiagramKey,
    ComputeDiagramPathsBounds,
    ComputeDiagramRoutes,
    EnsureDiagramContrast,
    LayoutDiagramText,
    MeasureDiagramTextWidth,
    MixDiagramColors,
    RenderDiagramSceneToSvg,
    ResolveDiagramExportTheme,
    ResolveEffectiveMarkerKind,
    TrimDiagramEdgePath,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramIdMap,
    type DiagramPoint,
    type DiagramRect,
    type DiagramResolvedTheme,
    type DiagramRouteResult,
    type DiagramScene,
    type DiagramSceneEdge,
    type DiagramSceneNode,
    type DiagramScenePath,
    type DiagramSceneTextRun,
} from '@memberjunction/diagram-core';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportDiagram,
    NormalizeDiagramArchivePath,
    type DiagramArchiveEntry,
    type DiagramArchiveLimits,
    type DiagramArchivePort,
} from '@memberjunction/diagram-core/formats';
import {
    ExportDiagramPng,
    type DiagramPngExportOptions,
} from '@memberjunction/diagram-core/dom';
import type { ERDExportFormat, ERDExportOutput } from '../interfaces/erd-types';
import type { LaidOutBand, LaidOutNode } from '../layout/compute-erd-layout';
import {
    BuildErdDiagramDocument,
    ComputeErdEdgeLabels,
    DEFAULT_ERD_FIELD_HEIGHT_PX,
    DEFAULT_ERD_HEADER_HEIGHT_PX,
    EstimateErdLabelSize,
    type ErdDiagramAdapterOptions,
    type ErdEdgeLabelPlacement,
} from '../layout/diagram-erd';

/** PKZIP local file header signature (little-endian). */
const ZIP_LOCAL_HEADER_SIG = 0x04034b50; // Standard PKZIP local file header magic bytes.
/** PKZIP central directory file header signature (little-endian). */
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50; // Standard PKZIP central directory header magic bytes.
/** PKZIP end-of-central-directory record signature (little-endian). */
const ZIP_EOCD_SIG = 0x06054b50; // Standard PKZIP EOCD record magic bytes.
/** Standard IEEE 802.3 CRC-32 polynomial (reversed). */
const CRC32_POLYNOMIAL = 0xedb88320; // Standard PKZIP CRC-32 reflection polynomial.
/** Maximum ZIP comment scan distance when reading back stored archives. */
const ZIP_MAX_EOCD_SCAN_BYTES = 65_557; // 22-byte EOCD + 65,535-byte max ZIP comment.
/** Export SVG/PNG orthogonal corner rounding radius (px) matching live ERD canvas. */
const ERD_EXPORT_CORNER_RADIUS_PX = 8; // Matches DEFAULT_ERD_CORNER_RADIUS_PX in diagram-erd.ts.
/** Export SVG/PNG port exit stub length (px) clearing crow's-foot cardinality glyphs. */
const ERD_EXPORT_STUB_OFFSET_PX = 18; // Matches DEFAULT_ERD_STUB_OFFSET_PX in diagram-erd.ts.
/** Export SVG/PNG sibling obstacle clearance (px) matching live ERD canvas. */
const ERD_EXPORT_CLEARANCE_PX = 12; // Matches DEFAULT_ERD_CLEARANCE_PX in diagram-erd.ts.
/** Export SVG/PNG outer viewBox padding (px) around diagram bounds. */
const ERD_EXPORT_PADDING_PX = 36; // Matches DEFAULT_SCENE_PADDING_PX in diagram-core/scene.ts.
/** WCAG AA normal-text contrast ratio floor applied to exported table text runs. */
const MIN_TEXT_CONTRAST_RATIO = 4.5; // WCAG 2.1 AA text legibility requirement (§5.1).
/** WCAG AA graphical contrast ratio floor applied to exported edge strokes and borders. */
const MIN_GRAPHICAL_CONTRAST_RATIO = 3.0; // WCAG 2.1 AA non-text graphical contrast requirement (§5.1).

const CRC32_TABLE = buildCrc32Table();

function buildCrc32Table(): Uint32Array {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let crc = i;
        for (let b = 0; b < 8; b++) {
            crc = (crc & 1) !== 0 ? (CRC32_POLYNOMIAL ^ (crc >>> 1)) : (crc >>> 1);
        }
        table[i] = crc >>> 0;
    }
    return table;
}

function computeCrc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.byteLength; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function writeStoredZip(entries: readonly DiagramArchiveEntry[]): Uint8Array {
    const localChunks: Uint8Array[] = [];
    const centralChunks: Uint8Array[] = [];
    let offset = 0;
    let centralSize = 0;

    for (const entry of entries) {
        const cleanName = NormalizeDiagramArchivePath(entry.Name);
        const nameBytes = EncodeDiagramUtf8(cleanName);
        const data = entry.Data;
        const crc = computeCrc32(data);
        const size = data.byteLength;

        const localHeader = new Uint8Array(30 + nameBytes.byteLength);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, ZIP_LOCAL_HEADER_SIG, true);
        lv.setUint16(4, 20, true); // version needed: 2.0
        lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
        lv.setUint16(8, 0, true); // compression method: 0 (store)
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.byteLength, true);
        localHeader.set(nameBytes, 30);

        localChunks.push(localHeader, data);

        const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
        const cv = new DataView(centralHeader.buffer);
        cv.setUint32(0, ZIP_CENTRAL_HEADER_SIG, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true); // method: store
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.byteLength, true);
        cv.setUint32(42, offset, true);
        centralHeader.set(nameBytes, 46);

        centralChunks.push(centralHeader);
        offset += localHeader.byteLength + data.byteLength;
        centralSize += centralHeader.byteLength;
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, ZIP_EOCD_SIG, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const totalLen = offset + centralSize + eocd.byteLength;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const chunk of localChunks) {
        out.set(chunk, cursor);
        cursor += chunk.byteLength;
    }
    for (const chunk of centralChunks) {
        out.set(chunk, cursor);
        cursor += chunk.byteLength;
    }
    out.set(eocd, cursor);
    return out;
}

function readStoredZip(bytes: Uint8Array, limits?: Partial<DiagramArchiveLimits>): Map<string, Uint8Array> {
    if (bytes.byteLength < 22) {
        throw new Error('Archive is too small to be a valid ZIP container.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const scanStart = Math.max(0, bytes.byteLength - ZIP_MAX_EOCD_SCAN_BYTES);
    let eocdOffset = -1;
    for (let i = bytes.byteLength - 22; i >= scanStart; i--) {
        if (view.getUint32(i, true) === ZIP_EOCD_SIG) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) {
        throw new Error('ZIP end-of-central-directory record not found.');
    }

    const entryCount = view.getUint16(eocdOffset + 10, true);
    if (limits?.MaxEntries !== undefined && entryCount > limits.MaxEntries) {
        throw new Error(`ZIP entry count (${entryCount}) exceeds limit (${limits.MaxEntries}).`);
    }

    const files = new Map<string, Uint8Array>();
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    let totalBytes = 0;

    for (let i = 0; i < entryCount; i++) {
        if (cdOffset + 46 > bytes.byteLength || view.getUint32(cdOffset, true) !== ZIP_CENTRAL_HEADER_SIG) {
            throw new Error(`Invalid ZIP central directory entry at index ${i}.`);
        }
        const method = view.getUint16(cdOffset + 10, true);
        if (method !== 0) {
            throw new Error(`Unsupported ZIP compression method ${method} in stored ERD archive port.`);
        }
        const expectedCrc = view.getUint32(cdOffset + 16, true);
        const compSize = view.getUint32(cdOffset + 20, true);
        const uncompSize = view.getUint32(cdOffset + 24, true);
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        const localOffset = view.getUint32(cdOffset + 42, true);

        const rawName = DecodeDiagramUtf8(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
        const normalizedName = NormalizeDiagramArchivePath(rawName);
        if (limits?.RejectDuplicateNames && files.has(normalizedName)) {
            throw new Error(`Duplicate ZIP entry '${normalizedName}' rejected.`);
        }
        if (compSize !== uncompSize) {
            throw new Error(`Mismatched stored entry size for '${normalizedName}'.`);
        }
        if (limits?.MaxSingleEntryBytes !== undefined && uncompSize > limits.MaxSingleEntryBytes) {
            throw new Error(`ZIP entry '${normalizedName}' exceeds single-entry byte limit.`);
        }
        totalBytes += uncompSize;
        if (limits?.MaxTotalUncompressedBytes !== undefined && totalBytes > limits.MaxTotalUncompressedBytes) {
            throw new Error('ZIP archive exceeds aggregate uncompressed byte limit.');
        }

        if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== ZIP_LOCAL_HEADER_SIG) {
            throw new Error(`Invalid local header for ZIP entry '${normalizedName}'.`);
        }
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compSize;
        if (dataEnd > bytes.byteLength) {
            throw new Error(`Truncated ZIP payload for entry '${normalizedName}'.`);
        }
        const payload = bytes.slice(dataStart, dataEnd);
        if (computeCrc32(payload) !== expectedCrc) {
            throw new Error(`CRC-32 mismatch for ZIP entry '${normalizedName}'.`);
        }
        files.set(normalizedName, payload);
        cdOffset += 46 + nameLen + extraLen + commentLen;
    }

    return files;
}

/**
 * Creates a self-contained PKZIP/OPC `DiagramArchivePort` for `.vsdx` export in both
 * browser and Node without adding runtime dependencies outside `@memberjunction/diagram-core`.
 */
export function CreateErdArchivePort(): DiagramArchivePort {
    return {
        ReadZip: (bytes, limits) => readStoredZip(bytes, limits),
        WriteZip: (entries) => writeStoredZip(entries),
        InflateRaw: () => {
            throw new Error('Raw DEFLATE inflation is not required for stored ERD .vsdx archives.');
        },
        DeflateRaw: (bytes) => bytes.slice(),
        NormalizePath: (rawPath) => NormalizeDiagramArchivePath(rawPath),
        EncodeUtf8: (text) => EncodeDiagramUtf8(text),
        DecodeUtf8: (bytes) => DecodeDiagramUtf8(bytes),
        EncodeBase64: (bytes) => EncodeDiagramBase64(bytes),
        DecodeBase64: (base64) => DecodeDiagramBase64Strict(base64),
    };
}

/** Options for `ExportErdDiagram`. */
export interface ExportErdDiagramOptions extends ErdDiagramAdapterOptions {
    FileName?: string;
    Appearance?: 'light' | 'dark';
    PngOptions?: DiagramPngExportOptions;
    Archive?: DiagramArchivePort;
    /** Optional hidden authorized field counts keyed by canonical node ID for "+N more" card footers. */
    HiddenFieldCounts?: ReadonlyMap<string, number>;
}

interface ErTableFieldRow {
    Name: string;
    Type: string;
    PK?: boolean;
    FK?: boolean;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

function extractErEntityFields(doc: DiagramDocument): Readonly<Record<string, readonly ErTableFieldRow[]>> {
    if (doc.SemanticModel?.Kind !== 'er') return {};
    return doc.SemanticModel.Entities;
}

function computeErdExportRoutes(doc: DiagramDocument): DiagramIdMap<DiagramRouteResult> {
    return ComputeDiagramRoutes(doc, {
        IncludeGroupHeaderObstacles: true,
        Radius: ERD_EXPORT_CORNER_RADIUS_PX,
        Offset: ERD_EXPORT_STUB_OFFSET_PX,
        Clearance: ERD_EXPORT_CLEARANCE_PX,
        EstimateLabelSize: EstimateErdLabelSize,
    });
}

function buildTableRowPathsAndText(
    node: DiagramSceneNode,
    rows: readonly ErTableFieldRow[],
    hiddenCount: number,
    theme: DiagramResolvedTheme,
    headerH: number,
    fieldH: number,
): { Paths: DiagramScenePath[]; TextRuns: DiagramSceneTextRun[] } {
    const { X: x, Y: y, Width: w, Height: h } = node.Bounds;
    const headerFill = MixDiagramColors(theme.Accent, theme.SurfaceCard, theme.Appearance === 'dark' ? 0.22 : 0.12);
    const borderColor = EnsureDiagramContrast(theme.BorderStrong, [theme.Surface, headerFill], MIN_GRAPHICAL_CONTRAST_RATIO);
    const titleColor = EnsureDiagramContrast(theme.TextPrimary, [headerFill], MIN_TEXT_CONTRAST_RATIO);
    const fieldNameColor = EnsureDiagramContrast(theme.TextPrimary, [theme.Surface], MIN_TEXT_CONTRAST_RATIO);
    const fieldTypeColor = EnsureDiagramContrast(theme.TextSecondary, [theme.Surface], MIN_TEXT_CONTRAST_RATIO);

    const paths: DiagramScenePath[] = [
        { PathD: BuildRoundedRectPath(x, y, w, h, 8), Fill: theme.Surface, Stroke: borderColor, StrokeWidth: 1.2 },
        { PathD: BuildTopRoundedRectPath(x, y, w, headerH, 8), Fill: headerFill, Stroke: 'none', StrokeWidth: 0 },
        { PathD: `M ${r2(x)} ${r2(y + headerH)} L ${r2(x + w)} ${r2(y + headerH)}`, Fill: 'none', Stroke: borderColor, StrokeWidth: 1 },
    ];
    const runs: DiagramSceneTextRun[] = [];

    const titleLayout = LayoutDiagramText(node.Label, {
        Box: { X: x + 12, Y: y + 4, Width: Math.max(24, w - 24), Height: Math.max(16, headerH - 8) },
        FontFamily: theme.HeadingFont,
        FontSize: 13,
        FontWeight: 600,
        Align: 'left',
        Color: titleColor,
        MaxLines: 1,
        VerticalAlign: 'middle',
    });
    runs.push(...titleLayout.Runs);

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        const ry = y + headerH + i * fieldH;
        if (ry + fieldH * 0.6 > y + h) break;

        if (i > 0) {
            paths.push({
                PathD: `M ${r2(x + 8)} ${r2(ry)} L ${r2(x + w - 8)} ${r2(ry)}`,
                Fill: 'none',
                Stroke: theme.Border,
                StrokeWidth: 0.6,
            });
        }

        let nameLeft = x + 8;
        if (row.PK || row.FK) {
            const tone = row.PK ? theme.Tones.warning : theme.Tones.brand;
            const chipText = row.PK ? 'PK' : 'FK';
            const chipW = 18;
            const chipH = 13;
            const chipX = x + 8;
            const chipY = ry + Math.round((fieldH - chipH) / 2);
            paths.push({
                PathD: BuildRoundedRectPath(chipX, chipY, chipW, chipH, 3),
                Fill: tone.Fill,
                Stroke: tone.Border,
                StrokeWidth: 0.8,
            });
            const chipColor = EnsureDiagramContrast(tone.Text, [tone.Fill], MIN_TEXT_CONTRAST_RATIO);
            const chipLayout = LayoutDiagramText(chipText, {
                Box: { X: chipX, Y: chipY, Width: chipW, Height: chipH },
                FontFamily: theme.BodyFont,
                FontSize: 7.5,
                FontWeight: 700,
                Align: 'center',
                Color: chipColor,
                MaxLines: 1,
                VerticalAlign: 'middle',
            });
            runs.push(...chipLayout.Runs);
            nameLeft = chipX + chipW + 4;
        }

        const typeText = row.Type?.trim() ?? '';
        const availW = Math.max(24, x + w - 8 - nameLeft);
        const nameFontSize = 10;
        const typeFontSize = 8.5;
        const neededNameW = Math.ceil(MeasureDiagramTextWidth(row.Name, nameFontSize, row.PK ? 600 : 400, false) + 6);
        const neededTypeW = typeText
            ? Math.ceil(MeasureDiagramTextWidth(typeText, typeFontSize, 400, false) + 4)
            : 0;
        const gapW = typeText ? 4 : 0;
        let reservedTypeW = 0;
        if (typeText) {
            if (neededNameW + gapW + neededTypeW <= availW) {
                reservedTypeW = neededTypeW;
            } else {
                const maxNameShare = Math.min(neededNameW, Math.floor(availW * 0.68));
                reservedTypeW = Math.max(0, Math.min(neededTypeW, availW - maxNameShare - gapW));
            }
        }
        const nameMaxW = Math.max(24, availW - (reservedTypeW > 0 ? reservedTypeW + gapW : 0));

        const nameLayout = LayoutDiagramText(row.Name, {
            Box: { X: nameLeft, Y: ry + 2, Width: nameMaxW, Height: Math.max(14, fieldH - 4) },
            FontFamily: theme.BodyFont,
            FontSize: nameFontSize,
            FontWeight: row.PK ? 600 : 400,
            Align: 'left',
            Color: fieldNameColor,
            MaxLines: 1,
            VerticalAlign: 'middle',
        });
        runs.push(...nameLayout.Runs);

        if (typeText && reservedTypeW >= 18) {
            const typeLayout = LayoutDiagramText(typeText, {
                Box: { X: x + w - 8 - reservedTypeW, Y: ry + 2, Width: reservedTypeW, Height: Math.max(14, fieldH - 4) },
                FontFamily: theme.BodyFont,
                FontSize: typeFontSize,
                FontWeight: 400,
                Align: 'right',
                Color: fieldTypeColor,
                MaxLines: 1,
                VerticalAlign: 'middle',
            });
            runs.push(...typeLayout.Runs);
        }
    }

    if (hiddenCount > 0) {
        const footerY = y + headerH + rows.length * fieldH + 4;
        if (footerY + 12 <= y + h) {
            const footerLayout = LayoutDiagramText(`+ ${hiddenCount} more fields`, {
                Box: { X: x + 8, Y: footerY, Width: Math.max(24, w - 16), Height: 14 },
                FontFamily: theme.BodyFont,
                FontSize: 9,
                FontWeight: 500,
                Align: 'center',
                Color: fieldTypeColor,
                MaxLines: 1,
                VerticalAlign: 'middle',
            });
            runs.push(...footerLayout.Runs);
        }
    }

    return { Paths: paths, TextRuns: runs };
}

function buildRoutedSceneEdge(
    baseEdge: DiagramSceneEdge,
    docEdge: DiagramEdge,
    route: DiagramRouteResult,
    theme: DiagramResolvedTheme,
    labelPlacement?: ErdEdgeLabelPlacement,
): DiagramSceneEdge {
    const startTip = route.Points[0]!;
    const endTip = route.Points[route.Points.length - 1]!;
    const startNeighbor = route.Points[1] ?? route.SecondPoint;
    const endNeighbor = route.Points[route.Points.length - 2] ?? route.PenultimatePoint;
    const sw = baseEdge.StrokeWidth;
    const startMarker = BuildDiagramMarkerGeometry(
        ResolveEffectiveMarkerKind(docEdge.StartMarker, 'none', docEdge.SourceCardinality),
        'start',
        startTip,
        startNeighbor,
        baseEdge.Color,
        theme.Surface,
        sw,
    );
    const endMarker = BuildDiagramMarkerGeometry(
        ResolveEffectiveMarkerKind(docEdge.EndMarker, 'arrow', docEdge.TargetCardinality),
        'end',
        endTip,
        endNeighbor,
        baseEdge.Color,
        theme.Surface,
        sw,
    );
    const trimmed = TrimDiagramEdgePath(
        route.PathD,
        route.Points,
        startMarker?.TrimDistance ?? 0,
        endMarker?.TrimDistance ?? 0,
    );
    const labelText = labelPlacement ? labelPlacement.Text : '';
    const labelRect: DiagramRect | undefined = labelPlacement
        ? {
              X: r2(labelPlacement.X - labelPlacement.Width / 2),
              Y: r2(labelPlacement.Y - labelPlacement.Height / 2),
              Width: r2(labelPlacement.Width),
              Height: r2(labelPlacement.Height),
          }
        : undefined;
    const labelLayout = labelText && labelRect
        ? LayoutDiagramText(labelText, {
              Box: {
                  X: labelRect.X + 4,
                  Y: labelRect.Y + 2,
                  Width: Math.max(12, labelRect.Width - 8),
                  Height: Math.max(12, labelRect.Height - 4),
              },
              FontFamily: theme.BodyFont,
              FontSize: 11,
              FontWeight: 500,
              Align: 'center',
              Color: EnsureDiagramContrast(theme.TextPrimary, [theme.Surface], MIN_TEXT_CONTRAST_RATIO),
              MaxLines: 1,
              VerticalAlign: 'middle',
          })
        : null;

    let minX = route.Bounds.MinX;
    let minY = route.Bounds.MinY;
    let maxX = route.Bounds.MaxX;
    let maxY = route.Bounds.MaxY;
    if (labelRect) {
        minX = Math.min(minX, labelRect.X);
        minY = Math.min(minY, labelRect.Y);
        maxX = Math.max(maxX, labelRect.X + labelRect.Width);
        maxY = Math.max(maxY, labelRect.Y + labelRect.Height);
    }
    for (const m of [startMarker, endMarker]) {
        const mb = m ? ComputeDiagramPathsBounds(m.Paths) : null;
        if (mb) {
            minX = Math.min(minX, mb.X);
            minY = Math.min(minY, mb.Y);
            maxX = Math.max(maxX, mb.X + mb.Width);
            maxY = Math.max(maxY, mb.Y + mb.Height);
        }
    }
    const bounds = {
        MinX: r2(minX),
        MinY: r2(minY),
        MaxX: r2(maxX),
        MaxY: r2(maxY),
        Width: Math.max(1, r2(maxX - minX)),
        Height: Math.max(1, r2(maxY - minY)),
    };

    return {
        ...baseEdge,
        PathD: route.PathD,
        LinePathD: trimmed.PathD,
        Points: route.Points.map((pt: DiagramPoint) => ({ X: pt.X, Y: pt.Y })),
        LinePoints: trimmed.Points,
        Bounds: bounds,
        ClippedBounds: { X: bounds.MinX, Y: bounds.MinY, Width: bounds.Width, Height: bounds.Height },
        Degraded: route.Degraded,
        StartMarker: startMarker,
        EndMarker: endMarker,
        LabelBounds: labelRect,
        LabelFill: labelRect ? theme.Surface : undefined,
        LabelBorder: labelRect ? EnsureDiagramContrast(theme.BorderStrong, [theme.Surface], MIN_GRAPHICAL_CONTRAST_RATIO) : undefined,
        LabelRuns: labelLayout ? labelLayout.Runs : [],
        LabelTruncated: Boolean(labelPlacement?.Truncated || labelLayout?.Truncated),
    };
}

/**
 * Builds the authoritative concrete `DiagramScene` for ERD SVG and PNG exports:
 *  - Computes header-avoiding orthogonal FK routes honoring SQL schema headers (F-6)
 *  - Renders full authorized visible table column rows (PK/FK chip, field name, type) (F-2)
 *  - Preserves crow's-foot cardinality markers and shaded SQL schema boxes
 */
export function BuildErdExportScene(
    doc: DiagramDocument,
    options: ExportErdDiagramOptions = {},
): DiagramScene {
    const theme = ResolveDiagramExportTheme({
        ThemeBinding: doc.Theme,
        Appearance: options.Appearance ?? 'light',
    });
    const baseScene = BuildDiagramScene(doc, doc.Pages?.[0]?.ID, theme);
    const routes = computeErdExportRoutes(doc);
    const erEntities = extractErEntityFields(doc);
    const headerH = options.HeaderHeight ?? DEFAULT_ERD_HEADER_HEIGHT_PX;
    const fieldH = options.FieldHeight ?? DEFAULT_ERD_FIELD_HEIGHT_PX;

    const docEdgeByKey = new Map<string, DiagramEdge>();
    for (const edge of doc.Edges) {
        docEdgeByKey.set(CanonicalDiagramKey(edge.ID), edge);
    }

    const layoutNodesForLabels: LaidOutNode[] = doc.Nodes.map((n) => ({
        id: n.ID,
        name: n.Label,
        schemaName: n.Subtitle,
        x: n.Position.X,
        y: n.Position.Y,
        width: n.Size.Width,
        height: n.Size.Height,
        fields: [],
        visibleFields: [],
        hasMore: false,
    }));
    const layoutBandsForLabels: LaidOutBand[] = doc.Groups.map((g) => ({
        schemaName: g.Label,
        x: g.Position.X,
        y: g.Position.Y,
        width: g.Size.Width,
        height: g.Size.Height,
    }));
    const laidOutEdgesForLabels = doc.Edges.flatMap((docEdge) => {
        const route = routes.Get(docEdge.ID);
        if (!route) return [];
        const srcKey = CanonicalDiagramKey(docEdge.SourceNodeID);
        const tgtKey = CanonicalDiagramKey(docEdge.TargetNodeID);
        return [{
            id: docEdge.ID,
            sourceId: docEdge.SourceNodeID,
            targetId: docEdge.TargetNodeID,
            sourceY: route.Points[0]?.Y ?? 0,
            points: route.Points.map((pt): [number, number] => [pt.X, pt.Y]),
            selfReference: srcKey === tgtKey,
            goingRight: (route.Points[route.Points.length - 1]?.X ?? 0) >= (route.Points[0]?.X ?? 0),
            sourceField: { id: docEdge.ID, name: docEdge.Label ?? '', isPrimaryKey: false },
            labelPoint: { x: route.LabelPoint.X, y: route.LabelPoint.Y },
            degraded: route.Degraded,
            labelOverlapsObstacle: route.LabelOverlapsObstacle,
        }];
    });
    const exportLabels = ComputeErdEdgeLabels(laidOutEdgesForLabels, layoutNodesForLabels, layoutBandsForLabels, {
        CrowsFoot: options.CrowsFoot ?? true,
        HoveredEdgeId: null,
    });

    const updatedEdges: DiagramSceneEdge[] = baseScene.Edges.map((edgeScene) => {
        const docEdge = docEdgeByKey.get(CanonicalDiagramKey(edgeScene.ID));
        const route = routes.Get(edgeScene.ID);
        if (!docEdge || !route) return edgeScene;
        return buildRoutedSceneEdge(edgeScene, docEdge, route, theme, exportLabels.Get(docEdge.ID));
    });

    const updatedNodes: DiagramSceneNode[] = baseScene.Nodes.map((nodeScene) => {
        if (nodeScene.Kind !== 'table') return nodeScene;
        const key = CanonicalDiagramKey(nodeScene.ID);
        const rows = erEntities[key];
        if (!rows || rows.length === 0) return nodeScene;
        const hiddenCount = options.HiddenFieldCounts?.get(key) ?? 0;
        const { Paths, TextRuns } = buildTableRowPathsAndText(nodeScene, rows, hiddenCount, theme, headerH, fieldH);
        return {
            ...nodeScene,
            Paths,
            TextRuns,
            SubtitleRuns: [],
            Badges: [],
            HiddenBadgeCount: 0,
            BadgesTruncated: false,
        };
    });

    let minX = baseScene.ContentBounds.MinX;
    let minY = baseScene.ContentBounds.MinY;
    let maxX = baseScene.ContentBounds.MaxX;
    let maxY = baseScene.ContentBounds.MaxY;
    for (const e of updatedEdges) {
        minX = Math.min(minX, e.Bounds.MinX);
        minY = Math.min(minY, e.Bounds.MinY);
        maxX = Math.max(maxX, e.Bounds.MaxX);
        maxY = Math.max(maxY, e.Bounds.MaxY);
    }
    const contentBounds = {
        MinX: r2(minX),
        MinY: r2(minY),
        MaxX: r2(maxX),
        MaxY: r2(maxY),
        Width: Math.max(1, r2(maxX - minX)),
        Height: Math.max(1, r2(maxY - minY)),
    };
    const vx = Math.floor(contentBounds.MinX - ERD_EXPORT_PADDING_PX);
    const vy = Math.floor(contentBounds.MinY - ERD_EXPORT_PADDING_PX);
    const viewBox: DiagramRect = baseScene.HasExplicitPageSize
        ? baseScene.ViewBox
        : {
              X: vx,
              Y: vy,
              Width: Math.max(1, Math.ceil(contentBounds.MaxX + ERD_EXPORT_PADDING_PX) - vx),
              Height: Math.max(1, Math.ceil(contentBounds.MaxY + ERD_EXPORT_PADDING_PX) - vy),
          };

    return {
        ...baseScene,
        ViewBox: viewBox,
        ClipRect: { ...viewBox },
        ContentBounds: contentBounds,
        Nodes: updatedNodes,
        Edges: updatedEdges,
    };
}

/**
 * Formats an ERD `DiagramDocument` copy for text-label drawing formats (`.drawio`, `.vsdx`)
 * so each table node displays its authorized visible rows (PK/FK, column name, type) and
 * each connector preserves header-avoiding orthogonal waypoints.
 */
function projectErdDocumentForDrawingFormats(doc: DiagramDocument): DiagramDocument {
    const erEntities = extractErEntityFields(doc);
    const routes = computeErdExportRoutes(doc);

    const nodes = doc.Nodes.map((node) => {
        if (node.Kind !== 'table') return node;
        const rows = erEntities[CanonicalDiagramKey(node.ID)];
        if (!rows || rows.length === 0) return node;
        const rowLines = rows.map((row) => {
            const tag = row.PK && row.FK ? '[PK,FK] ' : row.PK ? '[PK] ' : row.FK ? '[FK] ' : '';
            return `${tag}${row.Name}${row.Type ? ` : ${row.Type}` : ''}`;
        });
        return {
            ...node,
            Label: [node.Label, '---', ...rowLines].join('\n'),
        };
    });

    const edges = doc.Edges.map((edge) => {
        const routed = routes.Get(edge.ID);
        if (!routed || routed.Points.length <= 2) return edge;
        const waypoints = routed.Points.slice(1, -1).map((pt) => ({ X: pt.X, Y: pt.Y }));
        return { ...edge, Waypoints: waypoints };
    });

    return { ...doc, Nodes: nodes, Edges: edges };
}

/**
 * Synchronously exports an authorized ERD `DiagramDocument` to standalone concrete-palette
 * SVG markup including table column rows, shaded SQL schema boxes, crow's-foot cardinality
 * markers, and schema-header-avoiding orthogonal FK routes (used by `ExportAsSVG()` & SVG export).
 */
export function ExportErdDocumentToSvgString(
    doc: DiagramDocument,
    options: ExportErdDiagramOptions = {},
): string {
    const scene = BuildErdExportScene(doc, options);
    return RenderDiagramSceneToSvg(scene);
}

/**
 * Exports the authorized visible ERD layout to `.vsdx`, `.drawio`, Mermaid `erDiagram`,
 * standalone concrete-palette SVG, browser Canvas 2D PNG, or native JSON (§5.5).
 */
export async function ExportErdDiagram(
    nodes: readonly LaidOutNode[],
    bands: readonly LaidOutBand[],
    format: ERDExportFormat,
    options: ExportErdDiagramOptions = {},
): Promise<ERDExportOutput> {
    const doc = BuildErdDiagramDocument(nodes, bands, options);
    const hiddenFieldCounts = new Map<string, number>();
    for (const node of nodes) {
        if (node.hasMore && node.fields.length > node.visibleFields.length) {
            hiddenFieldCounts.set(CanonicalDiagramKey(node.id), node.fields.length - node.visibleFields.length);
        }
    }
    return ExportErdDocument(doc, format, { ...options, HiddenFieldCounts: hiddenFieldCounts });
}

/**
 * Exports a prebuilt authorized ERD `DiagramDocument` to the requested format.
 */
export async function ExportErdDocument(
    doc: DiagramDocument,
    format: ERDExportFormat,
    options: ExportErdDiagramOptions = {},
): Promise<ERDExportOutput> {
    const stem = (options.FileName || doc.Title || 'erd-diagram')
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'erd-diagram';

    if (format === 'png') {
        const scene = BuildErdExportScene(doc, options);
        const png = await ExportDiagramPng(scene, options.PngOptions);
        return {
            Format: 'png',
            MimeType: png.MimeType,
            FileName: `${stem}.png`,
            Bytes: png.Bytes,
            Warnings: [],
            Losses: [],
        };
    }

    if (format === 'svg') {
        const svg = ExportErdDocumentToSvgString(doc, options);
        return {
            Format: 'svg',
            MimeType: 'image/svg+xml',
            FileName: `${stem}.svg`,
            Bytes: EncodeDiagramUtf8(svg),
            Warnings: [],
            Losses: [],
        };
    }

    const exportDoc = format === 'drawio' || format === 'vsdx'
        ? projectErdDocumentForDrawingFormats(doc)
        : doc;

    const result = ExportDiagram(exportDoc, {
        Format: format,
        FileName: stem,
        ...(format === 'mermaid' ? { MermaidDialect: 'er' as const } : {}),
        ...(format === 'vsdx' ? { Archive: options.Archive ?? CreateErdArchivePort() } : {}),
        ...(format === 'json' ? { PrettyJson: true } : {}),
    });

    return {
        Format: format,
        MimeType: result.MimeType,
        FileName: result.FileName,
        Bytes: result.Bytes,
        Warnings: result.Warnings.map((w) => `[${w.Code}] ${w.Message}`),
        Losses: result.Losses.map((l) => `[${l.Code}] ${l.Message}`),
    };
}

/**
 * Triggers a client-side file download for an `ERDExportOutput` in browser environments.
 */
export function DownloadErdExport(output: ERDExportOutput): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return;
    }
    const copy = new Uint8Array(output.Bytes.byteLength);
    copy.set(output.Bytes);
    const blob = new Blob([copy.buffer], { type: output.MimeType });
    const url = URL.createObjectURL(blob);
    try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = output.FileName;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}
