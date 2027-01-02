/**
 * @fileoverview Native visual Diagram / Workflow / Whiteboard / Mermaid viewer rendered
 * with `react-native-svg` (works natively on iOS, Android, and Web with zero network egress).
 *
 * Features:
 * - Auto-fitted SVG canvas with groups/swimlanes, shape-aware nodes (rounded, rect, diamond,
 *   pill, sticky, entity card), directed edges with arrowheads & labels, and zoom controls
 * - Page switcher for multi-page Diagrams & Whiteboards
 * - Tap-to-inspect node details + structured Elements & Connections breakdown below the canvas
 * - Optional Mermaid source toggle when Mermaid syntax is attached
 */

import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { G, Line, Polygon, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { Icons } from '@/components/Icon';
import type {
    ParsedDiagramEdge,
    ParsedDiagramModel,
    ParsedDiagramNode,
    ParsedDiagramNodeStatus,
} from '@/artifacts/parsers/diagram-parser';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link DiagramArtifactView}. */
export interface DiagramArtifactViewProps {
    readonly Diagram: ParsedDiagramModel;
}

const CANVAS_PADDING = 28; // Outer SVG breathing room around outermost diagram nodes
const MIN_CANVAS_HEIGHT = 148; // Prevents collapsed SVG canvas on small horizontal diagrams without wasting vertical space
const MAX_CANVAS_HEIGHT = 520; // Bounds vertical canvas size so details remain reachable

function truncateSvgLabel(text: string, maxChars: number): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

function statusStrokeColor(status: ParsedDiagramNodeStatus, Colors: MobileColorPalette): string {
    switch (status) {
        case 'success':
            return Colors.positive;
        case 'warning':
            return Colors.warn;
        case 'error':
            return Colors.danger;
        case 'active':
            return Colors.agentResearch;
        case 'default':
        default:
            return Colors.brand;
    }
}

function nodeFillColor(node: ParsedDiagramNode, selected: boolean, Colors: MobileColorPalette): string {
    if (selected) return Colors.brandSoft;
    if (node.Shape === 'sticky') return Colors.warnSoft;
    if (node.Status === 'success') return Colors.positiveSoft;
    if (node.Status === 'error') return Colors.dangerSoft;
    return Colors.surface;
}

function computeArrowHead(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
): string {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const size = 9;
    const p1x = x2 - size * Math.cos(angle - Math.PI / 6);
    const p1y = y2 - size * Math.sin(angle - Math.PI / 6);
    const p2x = x2 - size * Math.cos(angle + Math.PI / 6);
    const p2y = y2 - size * Math.sin(angle + Math.PI / 6);
    return `${x2},${y2} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`;
}

/** Computes edge start/end clipped cleanly onto node boundaries. */
function computeEdgeEndpoints(
    src: ParsedDiagramNode,
    dst: ParsedDiagramNode,
): { X1: number; Y1: number; X2: number; Y2: number } {
    const sx = src.X + src.Width / 2;
    const sy = src.Y + src.Height / 2;
    const dx = dst.X + dst.Width / 2;
    const dy = dst.Y + dst.Height / 2;
    const vx = dx - sx;
    const vy = dy - sy;

    if (Math.abs(vx) < 0.001 && Math.abs(vy) < 0.001) {
        return { X1: sx, Y1: sy, X2: dx, Y2: dy };
    }

    const scaleToBox = (w: number, h: number): number => {
        const hw = w / 2;
        const hh = h / 2;
        const tx = Math.abs(vx) > 0.001 ? hw / Math.abs(vx) : Number.POSITIVE_INFINITY;
        const ty = Math.abs(vy) > 0.001 ? hh / Math.abs(vy) : Number.POSITIVE_INFINITY;
        return Math.min(tx, ty, 0.48);
    };

    const sT = scaleToBox(src.Width, src.Height);
    const dT = scaleToBox(dst.Width, dst.Height);
    return {
        X1: sx + vx * sT,
        Y1: sy + vy * sT,
        X2: dx - vx * dT,
        Y2: dy - vy * dT,
    };
}

function sourceBadgeLabel(kind: ParsedDiagramModel['SourceKind']): string {
    switch (kind) {
        case 'mj-workflow':
            return 'Workflow';
        case 'mj-whiteboard':
            return 'Whiteboard';
        case 'mermaid':
            return 'Mermaid Diagram';
        case 'excalidraw':
            return 'Diagram Canvas';
        case 'mj-diagram':
        case 'generic-graph':
        default:
            return 'Visual Diagram';
    }
}

/**
 * Renders a {@link ParsedDiagramModel} visually using native SVG + interactive node inspector.
 */
export function DiagramArtifactView({ Diagram }: DiagramArtifactViewProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { width } = useWindowDimensions();
    const [activePageId, setActivePageId] = useState<string>(Diagram.Pages[0]?.ID ?? 'page-1');
    const [zoom, setZoom] = useState<1 | 1.5 | 2>(1);
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [showSource, setShowSource] = useState(false);

    useEffect(() => {
        setActivePageId(Diagram.Pages[0]?.ID ?? 'page-1');
        setSelectedNodeId(null);
        setShowSource(false);
    }, [Diagram]);

    const resolvedPageId = Diagram.Pages.some((p) => p.ID === activePageId)
        ? activePageId
        : (Diagram.Pages[0]?.ID ?? 'page-1');

    const pageNodes = useMemo(
        () => Diagram.Nodes.filter((n) => n.PageID === resolvedPageId),
        [Diagram.Nodes, resolvedPageId],
    );
    const pageEdges = useMemo(
        () => Diagram.Edges.filter((e) => e.PageID === resolvedPageId),
        [Diagram.Edges, resolvedPageId],
    );
    const pageGroups = useMemo(
        () => Diagram.Groups.filter((g) => g.PageID === resolvedPageId),
        [Diagram.Groups, resolvedPageId],
    );
    const pageStrokes = useMemo(
        () => (Diagram.Strokes ?? []).filter((s) => s.PageID === resolvedPageId),
        [Diagram.Strokes, resolvedPageId],
    );
    const pageFreeEdges = useMemo(
        () => (Diagram.FreeEdges ?? []).filter((e) => e.PageID === resolvedPageId),
        [Diagram.FreeEdges, resolvedPageId],
    );

    const hasCanvasVisuals = pageNodes.length > 0 || pageStrokes.length > 0 || pageFreeEdges.length > 0;

    const nodeById = useMemo(() => {
        const map = new Map<string, ParsedDiagramNode>();
        for (const n of pageNodes) map.set(n.ID, n);
        return map;
    }, [pageNodes]);

    const bounds = useMemo(() => {
        // Compute canvas bounds incrementally (never spread huge ink point arrays into Math.min/Math.max).
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        const includePoint = (x: number, y: number) => {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        };
        const includeBox = (x: number, y: number, w: number, h: number) => {
            includePoint(x, y);
            includePoint(x + w, y + h);
        };

        for (const n of pageNodes) includeBox(n.X, n.Y, n.Width, n.Height);
        for (const g of pageGroups) includeBox(g.X, g.Y, g.Width, g.Height);
        for (const stroke of pageStrokes) {
            for (const pt of stroke.Points) includePoint(pt.X, pt.Y);
        }
        for (const edge of pageFreeEdges) {
            for (const pt of edge.Points) includePoint(pt.X, pt.Y);
        }

        if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
            return { MinX: 0, MinY: 0, Width: 360, Height: MIN_CANVAS_HEIGHT };
        }
        const padMinX = minX - CANVAS_PADDING;
        const padMinY = minY - CANVAS_PADDING;
        const padMaxX = maxX + CANVAS_PADDING;
        const padMaxY = maxY + CANVAS_PADDING;
        return {
            MinX: padMinX,
            MinY: padMinY,
            Width: Math.max(280, padMaxX - padMinX),
            Height: Math.max(160, padMaxY - padMinY),
        };
    }, [pageNodes, pageGroups, pageStrokes, pageFreeEdges]);

    const baseWidth = Math.max(280, width - 36);
    const aspect = bounds.Height / bounds.Width;
    const svgWidth = Math.round(baseWidth * zoom);
    const svgHeight = Math.round(
        Math.min(MAX_CANVAS_HEIGHT * zoom, Math.max(MIN_CANVAS_HEIGHT, svgWidth * aspect)),
    );
    const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;

    return (
        <View style={styles.root} testID="artifact-diagram-view">
            {/* Header pill strip + zoom/source controls */}
            <View style={styles.toolbar}>
                <View style={styles.metaPills}>
                    <View style={styles.pillBrand}>
                        <Icons.Layers size={12} color={Colors.brand} strokeWidth={2.2} />
                        <Text style={styles.pillBrandText}>{sourceBadgeLabel(Diagram.SourceKind)}</Text>
                    </View>
                    <View style={styles.pill}>
                        <Text style={styles.pillText}>
                            {pageNodes.length} node{pageNodes.length === 1 ? '' : 's'} · {pageEdges.length + pageFreeEdges.length} link
                            {pageEdges.length + pageFreeEdges.length === 1 ? '' : 's'}
                            {pageStrokes.length > 0 ? ` · ${pageStrokes.length} sketch${pageStrokes.length === 1 ? '' : 'es'}` : ''}
                        </Text>
                    </View>
                </View>

                <View style={styles.zoomGroup}>
                    {([1, 1.5, 2] as const).map((z) => (
                        <Pressable
                            key={z}
                            testID={`diagram-zoom-${z}`}
                            accessibilityRole="button"
                            onPress={() => setZoom(z)}
                            style={[styles.zoomBtn, zoom === z && styles.zoomBtnActive]}
                        >
                            <Text style={[styles.zoomBtnText, zoom === z && styles.zoomBtnTextActive]}>
                                {z === 1 ? 'Fit' : `${z}×`}
                            </Text>
                        </Pressable>
                    ))}
                    {Diagram.MermaidSource ? (
                        <Pressable
                            testID="diagram-toggle-mermaid"
                            accessibilityRole="button"
                            onPress={() => setShowSource((v) => !v)}
                            style={[styles.zoomBtn, showSource && styles.zoomBtnActive]}
                        >
                            <Text style={[styles.zoomBtnText, showSource && styles.zoomBtnTextActive]}>
                                {showSource ? 'Visual' : 'Mermaid'}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
            </View>

            {/* Page selector tabs */}
            {Diagram.Pages.length > 1 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pageTabs}>
                    {Diagram.Pages.map((p) => {
                        const active = p.ID === resolvedPageId;
                        return (
                            <Pressable
                                key={p.ID}
                                testID={`diagram-page-${p.ID}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => {
                                    setActivePageId(p.ID);
                                    setSelectedNodeId(null);
                                }}
                                style={[styles.pageTab, active && styles.pageTabActive]}
                            >
                                <Text style={[styles.pageTabText, active && styles.pageTabTextActive]}>{p.Name}</Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Mermaid source toggle or Visual SVG Canvas */}
            {showSource && Diagram.MermaidSource ? (
                <View style={styles.sourceCard} testID="diagram-mermaid-source">
                    <ScrollView horizontal directionalLockEnabled nestedScrollEnabled>
                        <Text style={styles.sourceText} selectable>
                            {Diagram.MermaidSource}
                        </Text>
                    </ScrollView>
                </View>
            ) : !hasCanvasVisuals ? (
                <View style={styles.emptyCard}>
                    <Text style={styles.emptyText}>No diagram elements on this page.</Text>
                </View>
            ) : (
                <View style={styles.canvasCard} testID="diagram-svg-canvas">
                    <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator>
                        <Svg
                            width={svgWidth}
                            height={svgHeight}
                            viewBox={`${bounds.MinX} ${bounds.MinY} ${bounds.Width} ${bounds.Height}`}
                        >
                            {/* Groups / Swimlanes */}
                            {pageGroups.map((g) => (
                                <G key={g.ID}>
                                    <Rect
                                        x={g.X}
                                        y={g.Y}
                                        width={g.Width}
                                        height={g.Height}
                                        rx={12}
                                        fill={Colors.surface2}
                                        stroke={Colors.line3}
                                        strokeWidth={1.5}
                                        strokeDasharray="6,4"
                                    />
                                    <SvgText
                                        x={g.X + 12}
                                        y={g.Y + 20}
                                        fill={Colors.ink3}
                                        fontSize={12}
                                        fontWeight="700"
                                    >
                                        {truncateSvgLabel(g.Label, 28)}
                                    </SvgText>
                                </G>
                            ))}

                            {/* Freehand Whiteboard Ink Strokes */}
                            {pageStrokes.map((stroke) => (
                                <Polyline
                                    key={stroke.ID}
                                    points={stroke.Points.map((pt) => `${pt.X},${pt.Y}`).join(' ')}
                                    fill="none"
                                    stroke={stroke.Color || Colors.ink}
                                    strokeWidth={stroke.StrokeWidth ?? 2.4}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            ))}

                            {/* Free-ended / Waypoint Whiteboard Connectors */}
                            {pageFreeEdges.map((edge) => {
                                const pts = edge.Points;
                                const last = pts[pts.length - 1];
                                const prev = pts[pts.length - 2];
                                const mid = pts[Math.floor(pts.length / 2)];
                                const strokeColor = edge.Color || Colors.ink3;
                                return (
                                    <G key={edge.ID}>
                                        <Polyline
                                            points={pts.map((pt) => `${pt.X},${pt.Y}`).join(' ')}
                                            fill="none"
                                            stroke={strokeColor}
                                            strokeWidth={1.8}
                                            strokeDasharray={edge.Dashed ? '5,4' : undefined}
                                        />
                                        {edge.Directed && prev && last ? (
                                            <Polygon
                                                points={computeArrowHead(prev.X, prev.Y, last.X, last.Y)}
                                                fill={strokeColor}
                                            />
                                        ) : null}
                                        {edge.Label && mid ? (
                                            <SvgText
                                                x={mid.X}
                                                y={mid.Y - 10}
                                                textAnchor="middle"
                                                fill={Colors.ink2}
                                                fontSize={10.5}
                                                fontWeight="600"
                                            >
                                                {truncateSvgLabel(edge.Label, 14)}
                                            </SvgText>
                                        ) : null}
                                    </G>
                                );
                            })}

                            {/* Directed / Undirected Node Edges (label positioned cleanly above shaft so arrowheads are never obscured) */}
                            {pageEdges.map((edge: ParsedDiagramEdge) => {
                                const src = nodeById.get(edge.SourceNodeID);
                                const dst = nodeById.get(edge.TargetNodeID);
                                if (!src || !dst) return null;
                                const pts = computeEdgeEndpoints(src, dst);
                                const midX = (pts.X1 + pts.X2) / 2;
                                const midY = (pts.Y1 + pts.Y2) / 2;
                                const isMostlyHorizontal = Math.abs(pts.X2 - pts.X1) >= Math.abs(pts.Y2 - pts.Y1);
                                const labelCenterX = isMostlyHorizontal ? midX : midX + 34;
                                const labelCenterY = isMostlyHorizontal ? midY - 16 : midY;
                                return (
                                    <G key={edge.ID}>
                                        <Line
                                            x1={pts.X1}
                                            y1={pts.Y1}
                                            x2={pts.X2}
                                            y2={pts.Y2}
                                            stroke={Colors.ink2}
                                            strokeWidth={1.9}
                                            strokeDasharray={edge.Dashed ? '5,4' : undefined}
                                        />
                                        {edge.Directed ? (
                                            <Polygon
                                                points={computeArrowHead(pts.X1, pts.Y1, pts.X2, pts.Y2)}
                                                fill={Colors.ink2}
                                            />
                                        ) : null}
                                        {edge.Label ? (() => {
                                            const labelText = truncateSvgLabel(edge.Label, 14);
                                            const pillW = Math.max(44, Math.min(82, Math.round(labelText.length * 6.2 + 12)));
                                            return (
                                                <G>
                                                    <Rect
                                                        x={labelCenterX - pillW / 2}
                                                        y={labelCenterY - 9}
                                                        width={pillW}
                                                        height={18}
                                                        rx={6}
                                                        fill={Colors.surface}
                                                        stroke={Colors.line2}
                                                        strokeWidth={1}
                                                    />
                                                    <SvgText
                                                        x={labelCenterX}
                                                        y={labelCenterY + 3.5}
                                                        textAnchor="middle"
                                                        fill={Colors.ink2}
                                                        fontSize={10}
                                                        fontWeight="600"
                                                    >
                                                        {labelText}
                                                    </SvgText>
                                                </G>
                                            );
                                        })() : null}
                                    </G>
                                );
                            })}

                            {/* Nodes */}
                            {pageNodes.map((node) => {
                                const selected = selectedNodeId === node.ID;
                                const stroke = statusStrokeColor(node.Status, Colors);
                                const fill = nodeFillColor(node, selected, Colors);
                                const cx = node.X + node.Width / 2;
                                const cy = node.Y + node.Height / 2;
                                const rx =
                                    node.Shape === 'pill'
                                        ? node.Height / 2
                                        : node.Shape === 'rect'
                                          ? 4
                                          : 12;

                                return (
                                    <G key={node.ID} onPress={() => setSelectedNodeId(node.ID)}>
                                        {node.Shape === 'diamond' ? (
                                            <Polygon
                                                points={`${cx},${node.Y} ${node.X + node.Width},${cy} ${cx},${node.Y + node.Height} ${node.X},${cy}`}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={selected ? 2.6 : 1.8}
                                            />
                                        ) : (
                                            <Rect
                                                x={node.X}
                                                y={node.Y}
                                                width={node.Width}
                                                height={node.Height}
                                                rx={rx}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={selected ? 2.6 : 1.8}
                                            />
                                        )}
                                        <SvgText
                                            x={cx}
                                            y={node.Subtitle ? cy - 4 : cy + 4}
                                            textAnchor="middle"
                                            fill={Colors.ink}
                                            fontSize={12.5}
                                            fontWeight="700"
                                        >
                                            {truncateSvgLabel(node.Label, 20)}
                                        </SvgText>
                                        {node.Subtitle ? (
                                            <SvgText
                                                x={cx}
                                                y={cy + 13}
                                                textAnchor="middle"
                                                fill={Colors.ink3}
                                                fontSize={10.5}
                                            >
                                                {truncateSvgLabel(node.Subtitle, 22)}
                                            </SvgText>
                                        ) : null}
                                    </G>
                                );
                            })}
                        </Svg>
                    </ScrollView>
                </View>
            )}

            {/* Selected Node Inspector */}
            {selectedNode ? (
                <View style={styles.inspectorCard} testID="diagram-node-inspector">
                    <View style={styles.inspectorHeader}>
                        <Text style={styles.inspectorTitle}>{selectedNode.Label}</Text>
                        {selectedNode.TypeLabel ? (
                            <View style={styles.pill}>
                                <Text style={styles.pillText}>{selectedNode.TypeLabel}</Text>
                            </View>
                        ) : null}
                    </View>
                    {selectedNode.Subtitle ? (
                        <Text style={styles.inspectorSub}>{selectedNode.Subtitle}</Text>
                    ) : null}
                    {selectedNode.Description ? (
                        <Text style={styles.inspectorDesc}>{selectedNode.Description}</Text>
                    ) : null}
                </View>
            ) : null}

            {/* Readable Elements & Connections outline for easy mobile reading */}
            {pageNodes.length > 0 ? (
                <View style={styles.outlineCard} testID="diagram-elements-list">
                    <Text style={styles.outlineHeading}>ELEMENTS</Text>
                    {pageNodes.map((n) => {
                        const outgoing = pageEdges.filter((e) => e.SourceNodeID === n.ID);
                        const selected = selectedNodeId === n.ID;
                        return (
                            <Pressable
                                key={`list-${n.ID}`}
                                testID={`diagram-node-row-${n.ID}`}
                                onPress={() => setSelectedNodeId(selected ? null : n.ID)}
                                style={[styles.outlineRow, selected && styles.outlineRowActive]}
                            >
                                <View
                                    style={[
                                        styles.statusDot,
                                        { backgroundColor: statusStrokeColor(n.Status, Colors) },
                                    ]}
                                />
                                <View style={styles.outlineBody}>
                                    <Text style={styles.outlineLabel} numberOfLines={1}>
                                        {n.Label}
                                    </Text>
                                    {n.Subtitle || n.TypeLabel ? (
                                        <Text style={styles.outlineSub} numberOfLines={1}>
                                            {n.Subtitle || n.TypeLabel}
                                        </Text>
                                    ) : null}
                                    {outgoing.length > 0 ? (
                                        <Text style={styles.outlineConn} numberOfLines={2}>
                                            →{' '}
                                            {outgoing
                                                .map((e) => {
                                                    const tgt = nodeById.get(e.TargetNodeID)?.Label ?? e.TargetNodeID;
                                                    return e.Label ? `${tgt} (${e.Label})` : tgt;
                                                })
                                                .join(', ')}
                                        </Text>
                                    ) : null}
                                </View>
                            </Pressable>
                        );
                    })}
                </View>
            ) : null}
        </View>
    );
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 10 },
        toolbar: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
        },
        metaPills: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
        pillBrand: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        pillBrandText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.brand },
        pill: {
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        pillText: { fontSize: 11.5, fontWeight: Type.medium, color: Colors.ink2 },

        zoomGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
        zoomBtn: {
            paddingHorizontal: 9,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        zoomBtnActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
        zoomBtnText: { fontSize: 11.5, fontWeight: Type.semibold, color: Colors.ink2 },
        zoomBtnTextActive: { color: Colors.inverse },

        pageTabs: { gap: 6 },
        pageTab: {
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        pageTabActive: { backgroundColor: Colors.brand, borderColor: Colors.brand },
        pageTabText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.ink2 },
        pageTabTextActive: { color: Colors.inverse },

        canvasCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.card,
        },
        sourceCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
        },
        sourceText: { fontFamily: MONO_FONT, fontSize: 12.5, color: Colors.ink, lineHeight: 19 },
        emptyCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 24,
            alignItems: 'center',
        },
        emptyText: { fontSize: 13.5, color: Colors.ink3 },

        inspectorCard: {
            backgroundColor: Colors.brandSoft,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.brand,
            padding: 12,
            gap: 4,
        },
        inspectorHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        inspectorTitle: { flex: 1, fontSize: 14.5, fontWeight: Type.bold, color: Colors.ink },
        inspectorSub: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.ink2 },
        inspectorDesc: { fontSize: 13, color: Colors.ink, lineHeight: 19, marginTop: 2 },

        outlineCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 12,
            gap: 6,
        },
        outlineHeading: { fontSize: 11, fontWeight: Type.bold, letterSpacing: 0.9, color: Colors.ink3, marginBottom: 2 },
        outlineRow: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 9,
            padding: 9,
            borderRadius: Radius.md,
            backgroundColor: Colors.bg,
        },
        outlineRowActive: { backgroundColor: Colors.brandSoft },
        statusDot: { width: 9, height: 9, borderRadius: 5, marginTop: 5 },
        outlineBody: { flex: 1, minWidth: 0, gap: 2 },
        outlineLabel: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        outlineSub: { fontSize: 12, color: Colors.ink3 },
        outlineConn: { fontSize: 12, color: Colors.brand, marginTop: 2 },
    });
