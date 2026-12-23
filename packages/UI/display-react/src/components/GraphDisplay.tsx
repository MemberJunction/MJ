/**
 * Pure L1R `GraphDisplay` widget powered by `GraphLayoutEngine`.
 * Supports `force`, `circular`, `hierarchy`, and `grid` deterministic layouts,
 * N-hop neighborhood filtering, category legend toggles, directed arrowheads,
 * cycle-detection indicator, keyboard navigation, synchronous cancelable events,
 * and a screen-reader `<table>` alternative.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  GraphLayoutEngine,
  type GraphEdgeInput,
  type GraphLayoutMode,
  type GraphNodeInput,
  type GraphViewConfigSpec,
  type PositionedGraphNode,
} from '@memberjunction/display-core';
import { DEFAULT_GRAPH_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterGraphNodeSelectEventArgs,
  BeforeExportEventArgs,
  BeforeGraphEdgeSelectEventArgs,
  BeforeGraphHopChangeEventArgs,
  BeforeGraphLayoutChangeEventArgs,
  BeforeGraphNodeSelectEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  ClampNumber,
  GetSeriesColorToken,
  ReadFieldText,
  ReadFieldValue,
  ResolveDatasetSchema,
  ToFiniteNumber,
} from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const GRAPH_SOURCE = 'GraphDisplay';
const GRAPH_WIDTH = 960; // Canonical deterministic layout width
const GRAPH_HEIGHT = 640; // Canonical deterministic layout height

/** Props for the pure L1R `GraphDisplay` widget. */
export interface GraphDisplayProps extends CommonDisplayWidgetProps {
  Config?: GraphViewConfigSpec;
  Nodes?: readonly GraphNodeInput[];
  Edges?: readonly GraphEdgeInput[];
  RenderNode?: (node: PositionedGraphNode, selected: boolean) => ReactNode;
  OnBeforeGraphNodeSelect?: (args: BeforeGraphNodeSelectEventArgs) => void;
  OnAfterGraphNodeSelect?: (args: AfterGraphNodeSelectEventArgs) => void;
  OnBeforeGraphEdgeSelect?: (args: BeforeGraphEdgeSelectEventArgs) => void;
  OnBeforeGraphLayoutChange?: (args: BeforeGraphLayoutChangeEventArgs) => void;
  OnBeforeGraphHopChange?: (args: BeforeGraphHopChangeEventArgs) => void;
}

/** Pure L1R `GraphDisplay` component powered by L0 `GraphLayoutEngine`. */
export const GraphDisplay = forwardRef<DisplayWidgetHandle, GraphDisplayProps>(function GraphDisplay(props, ref) {
  const {
    Data,
    Schema,
    Config,
    SelectedKeys,
    Nodes: explicitNodes,
    Edges: explicitEdges,
    RenderEmpty,
    EmptyLabel = 'No graph nodes or edges to display.',
    AriaLabel = 'Graph display',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeGraphNodeSelect,
    OnAfterGraphNodeSelect,
    OnBeforeGraphEdgeSelect,
    OnBeforeGraphLayoutChange,
    OnBeforeGraphHopChange,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<GraphViewConfigSpec>(
    () => ({ ...DEFAULT_GRAPH_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    GRAPH_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>(mergedConfig.layoutMode ?? 'force');
  const [hiddenCategories, setHiddenCategories] = useState<string[]>(() => [...(mergedConfig.hiddenCategories ?? [])]);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(mergedConfig.focusNodeId ?? null);
  const [maxHops, setMaxHops] = useState<number>(mergedConfig.maxHops ?? 2);
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);
  const selectedNodeId = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);

  const extracted = useMemo(() => {
    if (explicitNodes && explicitEdges) {
      return { Nodes: [...explicitNodes], Edges: [...explicitEdges] };
    }
    const sourceField = mergedConfig.sourceField || 'SourceID';
    const targetField = mergedConfig.targetField || 'TargetID';
    const nodeMap = new Map<string, GraphNodeInput>();
    const edges: GraphEdgeInput[] = [];
    Data.forEach((rec, idx) => {
      const s = ReadFieldText(rec, sourceField);
      const t = ReadFieldText(rec, targetField);
      if (!s || !t) return;
      const cat = mergedConfig.nodeCategoryField ? (ReadFieldText(rec, mergedConfig.nodeCategoryField) || undefined) : undefined;
      const w = mergedConfig.nodeWeightField ? (ToFiniteNumber(ReadFieldValue(rec, mergedConfig.nodeWeightField)) ?? undefined) : undefined;
      if (!nodeMap.has(s)) {
        const sLabel = mergedConfig.nodeLabelField ? (ReadFieldText(rec, mergedConfig.nodeLabelField) || s) : s;
        nodeMap.set(s, { ID: s, Label: sLabel, Category: cat, Weight: w });
      }
      if (!nodeMap.has(t)) {
        const tLabel = mergedConfig.nodeLabelField ? (ReadFieldText(rec, mergedConfig.nodeLabelField) || t) : t;
        nodeMap.set(t, { ID: t, Label: tLabel, Category: cat, Weight: w });
      }
      const edgeWeight = mergedConfig.edgeWeightField
        ? (ToFiniteNumber(ReadFieldValue(rec, mergedConfig.edgeWeightField)) ?? undefined)
        : undefined;
      edges.push({
        ID: `edge-${idx}-${s}-${t}`,
        SourceID: s,
        TargetID: t,
        Label: mergedConfig.edgeLabelField ? (ReadFieldText(rec, mergedConfig.edgeLabelField) || undefined) : undefined,
        Weight: edgeWeight,
        Directed: mergedConfig.directedEdges !== false,
      });
    });
    return { Nodes: Array.from(nodeMap.values()), Edges: edges };
  }, [explicitNodes, explicitEdges, Data, mergedConfig]);

  const categories = useMemo(
    () => Array.from(new Set(extracted.Nodes.map((n) => n.Category ?? 'Default'))).sort((a, b) => a.localeCompare(b)),
    [extracted.Nodes],
  );

  const filtered = useMemo(() => {
    const hidden = new Set(hiddenCategories);
    let nodes = extracted.Nodes.filter((n) => !hidden.has(n.Category ?? 'Default'));
    let edges = extracted.Edges;
    if (focusNodeId) {
      const hood = GraphLayoutEngine.FilterNeighborhood(nodes, edges, focusNodeId, maxHops);
      nodes = hood.Nodes;
      edges = hood.Edges;
    }
    return { Nodes: nodes, Edges: edges };
  }, [extracted, hiddenCategories, focusNodeId, maxHops]);

  const layout = useMemo(
    () => GraphLayoutEngine.ComputeLayout(filtered.Nodes, filtered.Edges, { Mode: layoutMode, Width: GRAPH_WIDTH, Height: GRAPH_HEIGHT }),
    [filtered, layoutMode],
  );

  const changeLayout = useCallback(
    (nextMode: GraphLayoutMode) => {
      const before = new BeforeGraphLayoutChangeEventArgs(GRAPH_SOURCE, nextMode);
      OnBeforeGraphLayoutChange?.(before);
      if (before.Cancel) return;
      setLayoutMode(nextMode);
      Announce(`Graph layout changed to ${nextMode}`);
    },
    [OnBeforeGraphLayoutChange, Announce],
  );

  const changeHops = useCallback(
    (nextFocus: string | null, nextHops: number) => {
      const before = new BeforeGraphHopChangeEventArgs(GRAPH_SOURCE, nextFocus, nextHops);
      OnBeforeGraphHopChange?.(before);
      if (before.Cancel) return;
      setFocusNodeId(nextFocus);
      setMaxHops(nextHops);
      Announce(nextFocus ? `Focused on ${nextFocus} within ${nextHops} hops` : 'Cleared neighborhood focus');
    },
    [OnBeforeGraphHopChange, Announce],
  );

  const selectNode = useCallback(
    (node: PositionedGraphNode) => {
      const before = new BeforeGraphNodeSelectEventArgs(GRAPH_SOURCE, node.ID, node.Label);
      OnBeforeGraphNodeSelect?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([node.ID])) return;
      OnAfterGraphNodeSelect?.(new AfterGraphNodeSelectEventArgs(GRAPH_SOURCE, node.ID, node.Label));
      Announce(`Selected graph node ${node.Label} (degree ${node.Degree})`);
    },
    [OnBeforeGraphNodeSelect, CommitSelection, OnAfterGraphNodeSelect, Announce],
  );

  const selectEdge = useCallback(
    (edgeId: string, sourceId: string, targetId: string) => {
      const before = new BeforeGraphEdgeSelectEventArgs(GRAPH_SOURCE, edgeId, sourceId, targetId);
      OnBeforeGraphEdgeSelect?.(before);
      if (before.Cancel) return;
      Announce(`Selected edge from ${sourceId} to ${targetId}`);
    },
    [OnBeforeGraphEdgeSelect, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(GRAPH_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name), svgRef.current);
      OnAfterExport?.(new AfterExportEventArgs(GRAPH_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => { setZoomScale(1); setFocusNodeId(null); },
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.2).toFixed(2)), 0.5, 3)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.2).toFixed(2)), 0.5, 3)),
      SelectItems: (keys) => { CommitSelection(keys.slice(0, 1)); },
      ClearSelection: () => { CommitSelection([]); setFocusNodeId(null); },
      ExpandAll: () => setHiddenCategories([]),
      CollapseAll: () => setHiddenCategories(categories.slice(1)),
      Export: handleExport,
      GetState: () => ({ LayoutMode: layoutMode, HiddenCategories: hiddenCategories, FocusNodeId: focusNodeId, MaxHops: maxHops, ZoomScale: zoomScale, SelectedNodeId: selectedNodeId }),
      ApplyState: (state) => {
        if (state['LayoutMode'] === 'force' || state['LayoutMode'] === 'circular' || state['LayoutMode'] === 'hierarchy' || state['LayoutMode'] === 'grid') {
          setLayoutMode(state['LayoutMode']);
        }
        if (Array.isArray(state['HiddenCategories'])) setHiddenCategories(state['HiddenCategories'] as string[]);
        if (state['FocusNodeId'] === null || typeof state['FocusNodeId'] === 'string') setFocusNodeId(state['FocusNodeId']);
        if (typeof state['MaxHops'] === 'number') setMaxHops(ClampNumber(Math.floor(state['MaxHops']), 1, 10));
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.5, 3));
        OnStateChange?.(new DisplayStateChangeEventArgs(GRAPH_SOURCE, state));
      },
    }),
    [CommitSelection, categories, handleExport, layoutMode, hiddenCategories, focusNodeId, maxHops, zoomScale, selectedNodeId, OnStateChange],
  );

  const catColorIndex = (cat?: string) => Math.max(0, categories.indexOf(cat ?? 'Default'));

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          {(['force', 'circular', 'hierarchy', 'grid'] as const).map((m) => (
            <button key={m} type="button" className="mj-display-btn" aria-pressed={layoutMode === m} onClick={() => changeLayout(m)}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </button>
          ))}
        </div>
        <div className="mj-display-toolbar-group">
          {layout.HasCycles && <span className="mj-display-badge mj-display-badge--warning">Cycle detected</span>}
          {focusNodeId && (
            <button type="button" className="mj-display-btn" onClick={() => changeHops(null, maxHops)}>
              Clear Focus ({focusNodeId})
            </button>
          )}
          <span className="mj-display-badge">
            {layout.Nodes.length} nodes · {layout.Edges.length} edges
          </span>
        </div>
      </div>

      {layout.Nodes.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-display-svg-stage">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
              style={{ width: `${Math.round(zoomScale * 100)}%`, height: 'auto', display: 'block' }}
              role="group"
              aria-label={`${AriaLabel} (${layoutMode} layout)`}
            >
              <defs>
                <marker id="mj-graph-arrow" viewBox="0 0 10 10" refX={10} refY={5} markerWidth={6} markerHeight={6} orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--mj-display-graph-edge)" />
                </marker>
              </defs>
              {layout.Edges.map((edge) => {
                const isActive = selectedNodeId === edge.SourceID || selectedNodeId === edge.TargetID;
                const weightStroke = edge.Weight ? ClampNumber(edge.Weight, 1, 5) : 1.5;
                return (
                  <g
                    key={edge.ID}
                    role="button"
                    tabIndex={0}
                    data-edge-id={edge.ID}
                    aria-label={`Edge from ${edge.SourceID} to ${edge.TargetID}${edge.Label ? `: ${edge.Label}` : ''}`}
                    onClick={() => selectEdge(edge.ID, edge.SourceID, edge.TargetID)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectEdge(edge.ID, edge.SourceID, edge.TargetID);
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <line
                      x1={edge.X1}
                      y1={edge.Y1}
                      x2={edge.X2}
                      y2={edge.Y2}
                      stroke={isActive ? 'var(--mj-display-graph-edge-active)' : 'var(--mj-display-graph-edge)'}
                      strokeWidth={isActive ? Math.max(2.5, weightStroke) : weightStroke}
                      markerEnd={edge.Directed !== false && mergedConfig.directedEdges !== false ? 'url(#mj-graph-arrow)' : undefined}
                    />
                    {mergedConfig.showEdgeLabels !== false && edge.Label && (
                      <text x={(edge.X1 + edge.X2) / 2} y={(edge.Y1 + edge.Y2) / 2 - 4} textAnchor="middle" fontSize={10} fill="var(--mj-display-text-muted)">
                        {edge.Label}
                      </text>
                    )}
                  </g>
                );
              })}

              {layout.Nodes.map((node) => {
                const isSelected = selectedNodeId === node.ID;
                const radius = ClampNumber(16 + (node.Weight ?? node.Degree) * 2, 14, 30);
                return (
                  <g
                    key={node.ID}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.Label}, degree ${node.Degree}`}
                    onClick={() => selectNode(node)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectNode(node);
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <circle
                      cx={node.X}
                      cy={node.Y}
                      r={radius}
                      fill="var(--mj-display-graph-node-bg)"
                      stroke={isSelected ? 'var(--mj-display-graph-edge-active)' : GetSeriesColorToken(catColorIndex(node.Category))}
                      strokeWidth={isSelected ? 3 : 2}
                    />
                    <text x={node.X} y={node.Y + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--mj-display-text)">
                      {node.Label.length > 14 ? `${node.Label.slice(0, 13)}…` : node.Label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {categories.length > 1 && (
            <div className="mj-display-legend" role="group" aria-label="Graph categories">
              {categories.map((cat) => {
                const isHidden = hiddenCategories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    className="mj-display-btn"
                    aria-pressed={!isHidden}
                    onClick={() =>
                      setHiddenCategories((prev) => (isHidden ? prev.filter((c) => c !== cat) : [...prev, cat]))
                    }
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          )}

          <ScreenReaderDataTable
            Caption={`${AriaLabel} nodes and connections table`}
            Headers={['Node', 'Category', 'Degree']}
            Rows={layout.Nodes.map((n) => [n.Label, n.Category ?? 'Default', n.Degree])}
          />
        </>
      )}
    </div>
  );
});
