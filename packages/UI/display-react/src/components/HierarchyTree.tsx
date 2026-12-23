/**
 * Pure L1R `HierarchyTree` widget powered by `HierarchyLayoutEngine`.
 * Supports `top-to-bottom` org chart, `left-to-right` taxonomy, and `radial` layouts,
 * real-time path search with ancestor auto-expansion, subtree focus, cycle-break warnings,
 * pointer drag & keyboard reparenting (`m` to grab, `Enter` on target, `Escape` cancels),
 * custom `RenderNodeCard` slot, zoom/fit, synchronous cancelable events, and a screen-reader table.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  HierarchyLayoutEngine,
  type HierarchyNodeInput,
  type HierarchyOrientation,
  type HierarchyViewConfigSpec,
  type PositionedHierarchyNode,
} from '@memberjunction/display-core';
import { DEFAULT_HIERARCHY_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterNodeReparentEventArgs,
  AfterNodeSelectEventArgs,
  AfterNodeToggleEventArgs,
  BeforeExportEventArgs,
  BeforeNodeReparentEventArgs,
  BeforeNodeSelectEventArgs,
  BeforeNodeToggleEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, ReadFieldText, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const HIERARCHY_SOURCE = 'HierarchyTree';
const CANVAS_PAD = 60; // Perimeter padding inside SVG viewBox

/** Computes initial collapsed node IDs from `initialExpandDepth` (cycle-safe) once. */
function computeCollapsedForDepth(
  nodes: readonly HierarchyNodeInput[],
  initialExpandDepth: number,
  explicitCollapsed: readonly string[] = [],
): Set<string> {
  const result = new Set<string>(explicitCollapsed);
  if (initialExpandDepth <= 0 || nodes.length === 0) return result;

  const byId = new Map<string, HierarchyNodeInput>();
  const childrenMap = new Map<string, string[]>();
  for (const n of nodes) {
    byId.set(n.ID, n);
    childrenMap.set(n.ID, []);
  }
  const roots: string[] = [];
  for (const n of nodes) {
    const pid = n.ParentID ?? null;
    if (pid && byId.has(pid) && pid !== n.ID) {
      childrenMap.get(pid)!.push(n.ID);
    } else {
      roots.push(n.ID);
    }
  }
  const visited = new Set<string>();
  const visit = (id: string, depth: number): void => {
    if (visited.has(id)) return;
    visited.add(id);
    if (depth >= initialExpandDepth && (childrenMap.get(id)?.length ?? 0) > 0) {
      result.add(id);
    }
    for (const childId of childrenMap.get(id) ?? []) {
      visit(childId, depth + 1);
    }
  };
  for (const rootId of roots) visit(rootId, 0);
  return result;
}

/** Props for the pure L1R `HierarchyTree` widget. */
export interface HierarchyTreeProps extends CommonDisplayWidgetProps {
  Config?: HierarchyViewConfigSpec;
  Nodes?: readonly HierarchyNodeInput[];
  RenderNodeCard?: (node: PositionedHierarchyNode, selected: boolean) => ReactNode;
  OnBeforeNodeToggle?: (args: BeforeNodeToggleEventArgs) => void;
  OnAfterNodeToggle?: (args: AfterNodeToggleEventArgs) => void;
  OnBeforeNodeSelect?: (args: BeforeNodeSelectEventArgs) => void;
  OnAfterNodeSelect?: (args: AfterNodeSelectEventArgs) => void;
  OnBeforeNodeReparent?: (args: BeforeNodeReparentEventArgs) => void;
  OnAfterNodeReparent?: (args: AfterNodeReparentEventArgs) => void;
}

/** Pure L1R `HierarchyTree` component powered by L0 `HierarchyLayoutEngine`. */
export const HierarchyTree = forwardRef<DisplayWidgetHandle, HierarchyTreeProps>(function HierarchyTree(props, ref) {
  const {
    Data,
    Schema,
    Config,
    Nodes: explicitNodes,
    GetRecordKey,
    SelectedKeys,
    RenderNodeCard,
    RenderEmpty,
    EmptyLabel = 'No hierarchy nodes to display.',
    AriaLabel = 'Hierarchy tree',
    ClassName,
    Style,
    Id,
    TestId,
    ReadOnly = false,
    OnBeforeNodeToggle,
    OnAfterNodeToggle,
    OnBeforeNodeSelect,
    OnAfterNodeSelect,
    OnBeforeNodeReparent,
    OnAfterNodeReparent,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<HierarchyViewConfigSpec>(
    () => ({ ...DEFAULT_HIERARCHY_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    HIERARCHY_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const parentField = mergedConfig.parentField || 'ParentID';
  const nameField = mergedConfig.nameField || resolvedSchema.TitleField || 'Name';
  const nodeW = mergedConfig.nodeWidth ?? 220;
  const nodeH = mergedConfig.nodeHeight ?? 84;

  const [parentOverrides, setParentOverrides] = useState<Record<string, string | null>>({});

  const nodesInput = useMemo<HierarchyNodeInput[]>(() => {
    const base = explicitNodes
      ? explicitNodes.map((n) => ({ ...n }))
      : Data.map((rec, idx) => ({
          ID: ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
          Name: ReadFieldText(rec, nameField, `Node ${idx + 1}`),
          ParentID: ReadFieldText(rec, parentField) || null,
          Subtitle: mergedConfig.subtitleField ? (ReadFieldText(rec, mergedConfig.subtitleField) || undefined) : undefined,
        }));
    return base.map((n) =>
      Object.prototype.hasOwnProperty.call(parentOverrides, n.ID)
        ? { ...n, ParentID: parentOverrides[n.ID] ?? null }
        : n,
    );
  }, [explicitNodes, Data, resolvedSchema, GetRecordKey, nameField, parentField, mergedConfig.subtitleField, parentOverrides]);

  const [orientation, setOrientation] = useState<HierarchyOrientation>(mergedConfig.orientation ?? 'top-to-bottom');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() =>
    computeCollapsedForDepth(nodesInput, mergedConfig.initialExpandDepth ?? 0, mergedConfig.collapsedNodeIds ?? []),
  );
  const depthSeededRef = useRef(nodesInput.length > 0);
  useEffect(() => {
    if (!depthSeededRef.current && nodesInput.length > 0) {
      depthSeededRef.current = true;
      setCollapsedIds(
        computeCollapsedForDepth(nodesInput, mergedConfig.initialExpandDepth ?? 0, mergedConfig.collapsedNodeIds ?? []),
      );
    }
  }, [nodesInput, mergedConfig.initialExpandDepth, mergedConfig.collapsedNodeIds]);

  const [focusId, setFocusId] = useState<string | null>(mergedConfig.focusRecordId ?? null);
  const [searchQuery, setSearchQuery] = useState('');
  const [movingNodeId, setMovingNodeId] = useState<string | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const draggingNodeRef = useRef<string | null>(null);
  draggingNodeRef.current = draggingNodeId;
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);

  const selectedId = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);

  // Do NOT pass InitialExpandDepth to L0 after seeding collapsedIds once,
  // so depth-collapsed nodes can be expanded interactively and via ExpandAll().
  const layout = useMemo(
    () =>
      HierarchyLayoutEngine.BuildLayout(nodesInput, {
        Orientation: orientation,
        NodeWidth: nodeW,
        NodeHeight: nodeH,
        SiblingSpacing: mergedConfig.siblingSpacing,
        LevelSpacing: mergedConfig.levelSpacing,
        CollapsedNodeIds: collapsedIds,
        FocusNodeId: focusId,
        SearchQuery: searchQuery,
      }),
    [nodesInput, orientation, nodeW, nodeH, mergedConfig.siblingSpacing, mergedConfig.levelSpacing, collapsedIds, focusId, searchQuery],
  );

  const toggleNode = useCallback(
    (node: PositionedHierarchyNode) => {
      if (node.DirectChildCount === 0) return;
      const expanding = !node.IsExpanded;
      const before = new BeforeNodeToggleEventArgs(HIERARCHY_SOURCE, node.ID, expanding);
      OnBeforeNodeToggle?.(before);
      if (before.Cancel) return;
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (expanding) next.delete(node.ID);
        else next.add(node.ID);
        return next;
      });
      OnAfterNodeToggle?.(new AfterNodeToggleEventArgs(HIERARCHY_SOURCE, node.ID, expanding));
      Announce(`${node.Name} ${expanding ? 'expanded' : 'collapsed'}`);
    },
    [OnBeforeNodeToggle, OnAfterNodeToggle, Announce],
  );

  const selectNode = useCallback(
    (node: PositionedHierarchyNode) => {
      const before = new BeforeNodeSelectEventArgs(HIERARCHY_SOURCE, node.ID, node.Name);
      OnBeforeNodeSelect?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([node.ID])) return;
      OnAfterNodeSelect?.(new AfterNodeSelectEventArgs(HIERARCHY_SOURCE, node.ID, node.Name));
      Announce(`Selected ${node.Name}`);
    },
    [OnBeforeNodeSelect, OnAfterNodeSelect, CommitSelection, Announce],
  );

  const reparentNode = useCallback(
    (nodeId: string, newParentId: string | null) => {
      if (ReadOnly || mergedConfig.allowDragDropReparent === false || nodeId === newParentId) return;
      const target = nodesInput.find((n) => n.ID === nodeId);
      if (!target) return;
      const oldParent = target.ParentID ?? null;
      const before = new BeforeNodeReparentEventArgs(HIERARCHY_SOURCE, nodeId, oldParent, newParentId);
      OnBeforeNodeReparent?.(before);
      if (before.Cancel) {
        Announce(`Reparent canceled for ${target.Name}`);
        return;
      }
      setParentOverrides((prev) => ({ ...prev, [nodeId]: newParentId }));
      OnAfterNodeReparent?.(new AfterNodeReparentEventArgs(HIERARCHY_SOURCE, nodeId, oldParent, newParentId));
      Announce(`Reparented ${target.Name} under ${newParentId ?? 'root'}`);
    },
    [ReadOnly, mergedConfig.allowDragDropReparent, nodesInput, OnBeforeNodeReparent, OnAfterNodeReparent, Announce],
  );

  const clearDrag = useCallback(() => {
    draggingNodeRef.current = null;
    setDraggingNodeId(null);
  }, []);

  useEffect(() => {
    if (!draggingNodeId) return;
    window.addEventListener('pointerup', clearDrag);
    window.addEventListener('pointercancel', clearDrag);
    window.addEventListener('dragend', clearDrag);
    return () => {
      window.removeEventListener('pointerup', clearDrag);
      window.removeEventListener('pointercancel', clearDrag);
      window.removeEventListener('dragend', clearDrag);
    };
  }, [Boolean(draggingNodeId), clearDrag]);

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(HIERARCHY_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name), svgRef.current);
      OnAfterExport?.(new AfterExportEventArgs(HIERARCHY_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => { setZoomScale(1); setFocusId(null); },
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.15).toFixed(2)), 0.5, 2.5)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.15).toFixed(2)), 0.5, 2.5)),
      SelectItems: (keys) => { CommitSelection(keys.slice(0, 1)); },
      ClearSelection: () => { CommitSelection([]); setMovingNodeId(null); },
      ExpandAll: () => setCollapsedIds(new Set()),
      CollapseAll: () => setCollapsedIds(new Set(nodesInput.map((n) => n.ID))),
      Export: handleExport,
      GetState: () => ({
        Orientation: orientation,
        CollapsedNodeIds: Array.from(collapsedIds),
        FocusNodeId: focusId,
        SearchQuery: searchQuery,
        ZoomScale: zoomScale,
        SelectedId: selectedId,
      }),
      ApplyState: (state) => {
        if (state['Orientation'] === 'top-to-bottom' || state['Orientation'] === 'left-to-right' || state['Orientation'] === 'radial') {
          setOrientation(state['Orientation']);
        }
        if (Array.isArray(state['CollapsedNodeIds'])) setCollapsedIds(new Set(state['CollapsedNodeIds'] as string[]));
        if (state['FocusNodeId'] === null || typeof state['FocusNodeId'] === 'string') setFocusId(state['FocusNodeId']);
        if (typeof state['SearchQuery'] === 'string') setSearchQuery(state['SearchQuery']);
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.5, 2.5));
        OnStateChange?.(new DisplayStateChangeEventArgs(HIERARCHY_SOURCE, state));
      },
    }),
    [CommitSelection, nodesInput, handleExport, orientation, collapsedIds, focusId, searchQuery, zoomScale, selectedId, OnStateChange],
  );

  const handleNodeKeyDown = (event: ReactKeyboardEvent<SVGGElement>, node: PositionedHierarchyNode) => {
    if (event.key === 'Escape' && movingNodeId) {
      setMovingNodeId(null);
      Announce('Reparent canceled');
      return;
    }
    if (event.key.toLowerCase() === 'm' && !ReadOnly && mergedConfig.allowDragDropReparent !== false) {
      event.preventDefault();
      if (!movingNodeId) {
        setMovingNodeId(node.ID);
        Announce(`Picked up ${node.Name}. Press Enter on destination parent or Escape to cancel.`);
      } else {
        reparentNode(movingNodeId, node.ID);
        setMovingNodeId(null);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (movingNodeId && movingNodeId !== node.ID) {
        reparentNode(movingNodeId, node.ID);
        setMovingNodeId(null);
      } else {
        selectNode(node);
      }
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      toggleNode(node);
    }
  };

  const viewMinX = layout.Bounds.MinX - nodeW / 2 - CANVAS_PAD;
  const viewMinY = layout.Bounds.MinY - nodeH / 2 - CANVAS_PAD;
  const viewW = Math.max(360, layout.Bounds.MaxX - layout.Bounds.MinX + nodeW + CANVAS_PAD * 2);
  const viewH = Math.max(240, layout.Bounds.MaxY - layout.Bounds.MinY + nodeH + CANVAS_PAD * 2);

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          {(['top-to-bottom', 'left-to-right', 'radial'] as const).map((o) => (
            <button key={o} type="button" className="mj-display-btn" aria-pressed={orientation === o} onClick={() => setOrientation(o)}>
              {o === 'top-to-bottom' ? 'Top-Down' : o === 'left-to-right' ? 'Left-Right' : 'Radial'}
            </button>
          ))}
        </div>
        <div className="mj-display-toolbar-group">
          {mergedConfig.showSearch !== false && (
            <input
              type="search"
              className="mj-display-input"
              placeholder="Search hierarchy..."
              aria-label="Search hierarchy"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          )}
          {layout.BrokenCycleEdges.length > 0 && (
            <span className="mj-display-badge mj-display-badge--warning">
              {layout.BrokenCycleEdges.length} cycle edge(s) broken
            </span>
          )}
          {focusId && (
            <button type="button" className="mj-display-btn" onClick={() => setFocusId(null)}>
              Reset Focus
            </button>
          )}
        </div>
      </div>

      {layout.Nodes.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-display-svg-stage">
            <svg
              ref={svgRef}
              viewBox={`${viewMinX} ${viewMinY} ${viewW} ${viewH}`}
              style={{ width: `${Math.round(zoomScale * 100)}%`, height: 'auto', display: 'block' }}
              role="group"
              aria-label={`${AriaLabel} (${orientation})`}
            >
              {layout.Links.map((link) => (
                <path
                  key={`${link.ParentID}->${link.ChildID}`}
                  d={`M ${link.X1} ${link.Y1} C ${link.X1} ${(link.Y1 + link.Y2) / 2}, ${link.X2} ${(link.Y1 + link.Y2) / 2}, ${link.X2} ${link.Y2}`}
                  fill="none"
                  stroke="var(--mj-display-hierarchy-link)"
                  strokeWidth={2}
                />
              ))}

              {layout.Nodes.map((node) => {
                const isSelected = selectedId === node.ID;
                const strokeColor = node.IsMatched
                  ? 'var(--mj-display-hierarchy-node-match)'
                  : isSelected
                    ? 'var(--mj-display-hierarchy-node-active)'
                    : 'var(--mj-display-border-strong)';
                return (
                  <g
                    key={node.ID}
                    role="button"
                    tabIndex={0}
                    data-node-id={node.ID}
                    aria-expanded={node.DirectChildCount > 0 ? node.IsExpanded : undefined}
                    aria-pressed={isSelected}
                    aria-label={`${node.Name}${node.DirectChildCount > 0 ? `, ${node.DirectChildCount} children` : ''}`}
                    onClick={() => selectNode(node)}
                    onPointerDown={() => {
                      if (!ReadOnly && mergedConfig.allowDragDropReparent !== false) {
                        draggingNodeRef.current = node.ID;
                        setDraggingNodeId(node.ID);
                      }
                    }}
                    onPointerUp={(e) => {
                      const draggedId = draggingNodeRef.current;
                      clearDrag();
                      if (draggedId && draggedId !== node.ID) {
                        e.stopPropagation();
                        reparentNode(draggedId, node.ID);
                      }
                    }}
                    onPointerCancel={clearDrag}
                    onDragEnd={clearDrag}
                    onKeyDown={(e) => handleNodeKeyDown(e, node)}
                    style={{ cursor: ReadOnly || mergedConfig.allowDragDropReparent === false ? 'pointer' : 'grab' }}
                  >
                    {RenderNodeCard ? (
                      <foreignObject x={node.X - nodeW / 2} y={node.Y - nodeH / 2} width={nodeW} height={nodeH}>
                        {RenderNodeCard(node, isSelected)}
                      </foreignObject>
                    ) : (
                      <>
                        <rect
                          x={node.X - nodeW / 2}
                          y={node.Y - nodeH / 2}
                          width={nodeW}
                          height={nodeH}
                          rx={8}
                          fill="var(--mj-display-bg-elevated)"
                          stroke={strokeColor}
                          strokeWidth={node.IsMatched || isSelected ? 2.5 : 1.5}
                        />
                        <text x={node.X} y={node.Y - 4} textAnchor="middle" fontSize={13} fontWeight={600} fill="var(--mj-display-text)">
                          {node.Name.length > 20 ? `${node.Name.slice(0, 19)}…` : node.Name}
                        </text>
                        {node.Subtitle && (
                          <text x={node.X} y={node.Y + 14} textAnchor="middle" fontSize={11} fill="var(--mj-display-text-muted)">
                            <title>{node.Subtitle}</title>
                            {node.Subtitle.length > 24 ? `${node.Subtitle.slice(0, 23)}…` : node.Subtitle}
                          </text>
                        )}
                      </>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
          <ScreenReaderDataTable
            Caption={`${AriaLabel} structure table`}
            Headers={['Name', 'Parent', 'Depth', 'Children']}
            Rows={layout.Nodes.map((n) => [n.Name, n.ParentKey ?? 'Root', n.Depth, n.DirectChildCount])}
          />
        </>
      )}
    </div>
  );
});
