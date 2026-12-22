/**
 * Pure L1R `TreeView` widget powered by `HierarchyLayoutEngine`.
 * Implements WAI-ARIA `role="tree"` / `role="treeitem"` with `aria-expanded`, `aria-level`,
 * full roving tabindex keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`ArrowRight`/`ArrowLeft`/`Enter`/`Space`),
 * pointer drag & keyboard reparenting (`m` to grab node, `Enter` on target to reparent, `Escape` to cancel),
 * search filtering, and synchronous `MJCancellableEventArgs`.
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
  type PositionedHierarchyNode,
} from '@memberjunction/display-core';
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
import { EscapeCsvCell } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, ReadFieldText, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

const TREE_SOURCE = 'TreeView';

/** Props for the pure L1R `TreeView` widget. */
export interface TreeViewProps extends CommonDisplayWidgetProps {
  Nodes?: readonly HierarchyNodeInput[];
  ParentField?: string;
  NameField?: string;
  ShowSearch?: boolean;
  AllowReparent?: boolean;
  RenderNode?: (node: PositionedHierarchyNode, selected: boolean) => ReactNode;
  OnBeforeNodeToggle?: (args: BeforeNodeToggleEventArgs) => void;
  OnAfterNodeToggle?: (args: AfterNodeToggleEventArgs) => void;
  OnBeforeNodeSelect?: (args: BeforeNodeSelectEventArgs) => void;
  OnAfterNodeSelect?: (args: AfterNodeSelectEventArgs) => void;
  OnBeforeNodeReparent?: (args: BeforeNodeReparentEventArgs) => void;
  OnAfterNodeReparent?: (args: AfterNodeReparentEventArgs) => void;
}

/** Pure L1R accessible `TreeView` component. */
export const TreeView = forwardRef<DisplayWidgetHandle, TreeViewProps>(function TreeView(props, ref) {
  const {
    Data,
    Schema,
    Nodes: explicitNodes,
    ParentField = 'ParentID',
    NameField = 'Name',
    GetRecordKey,
    SelectedKeys,
    ShowSearch = true,
    AllowReparent = true,
    RenderNode,
    RenderEmpty,
    EmptyLabel = 'No tree items to display.',
    AriaLabel = 'Tree view',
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

  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    TREE_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [movingNodeId, setMovingNodeId] = useState<string | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const draggingNodeRef = useRef<string | null>(null);
  draggingNodeRef.current = draggingNodeId;
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [parentOverrides, setParentOverrides] = useState<Record<string, string | null>>({});
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);
  const itemRefs = useRef<Map<string, HTMLLIElement>>(new Map());

  const selectedId = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);

  const nodesInput = useMemo<HierarchyNodeInput[]>(() => {
    const base = explicitNodes
      ? explicitNodes.map((n) => ({ ...n }))
      : Data.map((rec, idx) => ({
          ID: ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
          Name: ReadFieldText(rec, NameField, `Node ${idx + 1}`),
          ParentID: ReadFieldText(rec, ParentField) || null,
        }));
    return base.map((n) =>
      Object.prototype.hasOwnProperty.call(parentOverrides, n.ID)
        ? { ...n, ParentID: parentOverrides[n.ID] ?? null }
        : n,
    );
  }, [explicitNodes, Data, resolvedSchema, GetRecordKey, NameField, ParentField, parentOverrides]);

  const layout = useMemo(
    () => HierarchyLayoutEngine.BuildLayout(nodesInput, { CollapsedNodeIds: collapsedIds, SearchQuery: searchQuery }),
    [nodesInput, collapsedIds, searchQuery],
  );

  const effectiveActiveId = useMemo(() => {
    if (activeNodeId && layout.Nodes.some((n) => n.ID === activeNodeId)) return activeNodeId;
    return layout.Nodes[0]?.ID ?? null;
  }, [activeNodeId, layout.Nodes]);

  const clearDrag = useCallback(() => {
    draggingNodeRef.current = null;
    setDraggingNodeId(null);
  }, []);

  useEffect(() => {
    if (!draggingNodeId) return;
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('pointercancel', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('pointercancel', clearDrag);
    };
  }, [Boolean(draggingNodeId), clearDrag]);

  const focusNodeAt = useCallback(
    (index: number) => {
      const clamped = ClampNumber(index, 0, Math.max(0, layout.Nodes.length - 1));
      const target = layout.Nodes[clamped];
      if (!target) return;
      setActiveNodeId(target.ID);
      itemRefs.current.get(target.ID)?.focus();
    },
    [layout.Nodes],
  );

  const toggleNode = useCallback(
    (node: PositionedHierarchyNode) => {
      if (node.DirectChildCount === 0) return;
      const expanding = !node.IsExpanded;
      const before = new BeforeNodeToggleEventArgs(TREE_SOURCE, node.ID, expanding);
      OnBeforeNodeToggle?.(before);
      if (before.Cancel) return;
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (expanding) next.delete(node.ID);
        else next.add(node.ID);
        return next;
      });
      OnAfterNodeToggle?.(new AfterNodeToggleEventArgs(TREE_SOURCE, node.ID, expanding));
      Announce(`${node.Name} ${expanding ? 'expanded' : 'collapsed'}`);
    },
    [OnBeforeNodeToggle, OnAfterNodeToggle, Announce],
  );

  const selectNode = useCallback(
    (node: PositionedHierarchyNode) => {
      const before = new BeforeNodeSelectEventArgs(TREE_SOURCE, node.ID, node.Name);
      OnBeforeNodeSelect?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([node.ID])) return;
      setActiveNodeId(node.ID);
      OnAfterNodeSelect?.(new AfterNodeSelectEventArgs(TREE_SOURCE, node.ID, node.Name));
      Announce(`Selected ${node.Name}`);
    },
    [OnBeforeNodeSelect, OnAfterNodeSelect, CommitSelection, Announce],
  );

  const reparentNode = useCallback(
    (nodeId: string, newParentId: string | null) => {
      if (ReadOnly || !AllowReparent || nodeId === newParentId) return;
      const existing = nodesInput.find((n) => n.ID === nodeId);
      if (!existing) return;
      const oldParentId = existing.ParentID ?? null;
      const before = new BeforeNodeReparentEventArgs(TREE_SOURCE, nodeId, oldParentId, newParentId);
      OnBeforeNodeReparent?.(before);
      if (before.Cancel) {
        Announce(`Reparent canceled for ${existing.Name}`);
        return;
      }
      setParentOverrides((prev) => ({ ...prev, [nodeId]: newParentId }));
      OnAfterNodeReparent?.(new AfterNodeReparentEventArgs(TREE_SOURCE, nodeId, oldParentId, newParentId));
      Announce(`Moved ${existing.Name} under ${newParentId ?? 'root'}`);
    },
    [ReadOnly, AllowReparent, nodesInput, OnBeforeNodeReparent, OnAfterNodeReparent, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(TREE_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload =
        format === 'json'
          ? `${JSON.stringify(layout.Nodes, null, 2)}\n`
          : ['ID,Name,ParentID,Depth', ...layout.Nodes.map((n) => [n.ID, n.Name, n.ParentKey ?? '', n.Depth].map(EscapeCsvCell).join(','))].join('\n');
      OnAfterExport?.(new AfterExportEventArgs(TREE_SOURCE, format, payload));
      return payload;
    },
    [layout.Nodes, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.1).toFixed(2)), 0.75, 1.6)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.1).toFixed(2)), 0.75, 1.6)),
      SelectItems: (keys) => { CommitSelection(keys.slice(0, 1)); },
      ClearSelection: () => { CommitSelection([]); setMovingNodeId(null); },
      ExpandAll: () => setCollapsedIds(new Set()),
      CollapseAll: () => setCollapsedIds(new Set(nodesInput.map((n) => n.ID))),
      Export: handleExport,
      GetState: () => ({
        CollapsedIds: Array.from(collapsedIds),
        SelectedId: selectedId,
        SearchQuery: searchQuery,
        ZoomScale: zoomScale,
      }),
      ApplyState: (state) => {
        if (Array.isArray(state['CollapsedIds'])) setCollapsedIds(new Set(state['CollapsedIds'] as string[]));
        if (typeof state['SearchQuery'] === 'string') setSearchQuery(state['SearchQuery']);
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 1.6));
        OnStateChange?.(new DisplayStateChangeEventArgs(TREE_SOURCE, state));
      },
    }),
    [CommitSelection, nodesInput, handleExport, collapsedIds, selectedId, searchQuery, zoomScale, OnStateChange],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>, node: PositionedHierarchyNode, idx: number) => {
    // Do not intercept Enter/Space/Arrows fired from a nested expand/collapse button or custom control.
    if (event.target !== event.currentTarget) return;

    if (event.key === 'Escape' && movingNodeId) {
      setMovingNodeId(null);
      Announce('Reparent canceled');
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusNodeAt(idx + 1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusNodeAt(idx - 1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      focusNodeAt(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      focusNodeAt(layout.Nodes.length - 1);
      return;
    }
    if (event.key.toLowerCase() === 'm' && AllowReparent && !ReadOnly) {
      event.preventDefault();
      if (!movingNodeId) {
        setMovingNodeId(node.ID);
        Announce(`Moving ${node.Name}. Navigate to new parent and press Enter, or Escape to cancel.`);
      } else {
        reparentNode(movingNodeId, node.ID);
        setMovingNodeId(null);
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (movingNodeId && movingNodeId !== node.ID) {
        reparentNode(movingNodeId, node.ID);
        setMovingNodeId(null);
      } else {
        selectNode(node);
      }
      return;
    }
    if (event.key === 'ArrowRight' && node.DirectChildCount > 0 && !node.IsExpanded) {
      event.preventDefault();
      toggleNode(node);
    } else if (event.key === 'ArrowLeft' && node.DirectChildCount > 0 && node.IsExpanded) {
      event.preventDefault();
      toggleNode(node);
    }
  };

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      {ShowSearch && (
        <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
          <input
            type="search"
            className="mj-display-input"
            placeholder="Search tree..."
            aria-label="Search tree"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {movingNodeId && <span className="mj-display-badge mj-display-badge--info">Moving {movingNodeId}</span>}
        </div>
      )}

      {layout.Nodes.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <ul className="mj-tree-list" role="tree" aria-label={AriaLabel} style={{ fontSize: `${zoomScale}em` }}>
          {layout.Nodes.map((node, idx) => {
            const isSelected = selectedId === node.ID;
            const isActive = effectiveActiveId === node.ID;
            return (
              <li
                key={node.ID}
                ref={(el) => {
                  if (el) itemRefs.current.set(node.ID, el);
                  else itemRefs.current.delete(node.ID);
                }}
                role="treeitem"
                tabIndex={isActive ? 0 : -1}
                data-node-id={node.ID}
                aria-level={node.Depth + 1}
                aria-expanded={node.DirectChildCount > 0 ? node.IsExpanded : undefined}
                aria-selected={isSelected}
                draggable={AllowReparent && !ReadOnly}
                className={`mj-tree-item${node.IsMatched ? ' mj-tree-item--matched' : ''}`}
                style={{ paddingLeft: `${8 + node.Depth * 18}px` }}
                onClick={() => selectNode(node)}
                onFocus={() => setActiveNodeId(node.ID)}
                onDragStart={(e) => {
                  if (e.target !== e.currentTarget && (e.target as Element).closest('button,input,a')) return;
                  if (AllowReparent && !ReadOnly) {
                    if (e.dataTransfer) {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', node.ID);
                    }
                    draggingNodeRef.current = node.ID;
                    setDraggingNodeId(node.ID);
                  }
                }}
                onDragEnd={clearDrag}
                onPointerCancel={clearDrag}
                onDragOver={(e) => {
                  if (AllowReparent && !ReadOnly) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const draggedId = draggingNodeRef.current;
                  clearDrag();
                  if (draggedId && draggedId !== node.ID) reparentNode(draggedId, node.ID);
                }}
                onKeyDown={(e) => handleKeyDown(e, node, idx)}
              >
                {node.DirectChildCount > 0 ? (
                  <button
                    type="button"
                    className="mj-display-btn"
                    style={{ padding: '1px 5px', fontSize: '0.7rem' }}
                    aria-label={`${node.IsExpanded ? 'Collapse' : 'Expand'} ${node.Name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleNode(node);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
                    }}
                  >
                    {node.IsExpanded ? '▾' : '▸'}
                  </button>
                ) : (
                  <span style={{ width: '20px', display: 'inline-block' }} aria-hidden="true" />
                )}
                {RenderNode ? RenderNode(node, isSelected) : <span>{node.Name}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
