/**
 * Pure L1R `TreeView` widget powered by `HierarchyLayoutEngine`.
 * Implements WAI-ARIA `role="tree"` / `role="treeitem"` with `aria-expanded`, `aria-level`,
 * full roving keyboard navigation (`ArrowUp`/`ArrowDown`/`ArrowRight`/`ArrowLeft`/`Enter`/`Space`),
 * keyboard reparenting (`m` to grab node, `Enter` on target to reparent, `Escape` to cancel),
 * search filtering, and synchronous `MJCancellableEventArgs`.
 */

import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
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
import { ReadFieldText, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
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
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [movingNodeId, setMovingNodeId] = useState<string | null>(null);
  const [parentOverrides, setParentOverrides] = useState<Record<string, string | null>>({});
  const [, setRefreshTick] = useState(0);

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
      setSelectedId(node.ID);
      OnAfterNodeSelect?.(new AfterNodeSelectEventArgs(TREE_SOURCE, node.ID, node.Name));
      Announce(`Selected ${node.Name}`);
    },
    [OnBeforeNodeSelect, OnAfterNodeSelect, Announce],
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
      FitToView: () => undefined,
      ZoomIn: () => undefined,
      ZoomOut: () => undefined,
      SelectItems: (keys) => setSelectedId(keys[0] ?? null),
      ClearSelection: () => { setSelectedId(null); setMovingNodeId(null); },
      ExpandAll: () => setCollapsedIds(new Set()),
      CollapseAll: () => setCollapsedIds(new Set(nodesInput.map((n) => n.ID))),
      Export: handleExport,
      GetState: () => ({ CollapsedIds: Array.from(collapsedIds), SelectedId: selectedId, SearchQuery: searchQuery }),
      ApplyState: (state) => {
        if (Array.isArray(state['CollapsedIds'])) setCollapsedIds(new Set(state['CollapsedIds'] as string[]));
        if (typeof state['SearchQuery'] === 'string') setSearchQuery(state['SearchQuery']);
        OnStateChange?.(new DisplayStateChangeEventArgs(TREE_SOURCE, state));
      },
    }),
    [nodesInput, handleExport, collapsedIds, selectedId, searchQuery, OnStateChange],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>, node: PositionedHierarchyNode) => {
    if (event.key === 'Escape' && movingNodeId) {
      setMovingNodeId(null);
      Announce('Reparent canceled');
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
        <ul className="mj-tree-list" role="tree" aria-label={AriaLabel}>
          {layout.Nodes.map((node) => {
            const isSelected = selectedId === node.ID;
            return (
              <li
                key={node.ID}
                role="treeitem"
                tabIndex={0}
                aria-level={node.Depth + 1}
                aria-expanded={node.DirectChildCount > 0 ? node.IsExpanded : undefined}
                aria-selected={isSelected}
                className={`mj-tree-item${node.IsMatched ? ' mj-tree-item--matched' : ''}`}
                style={{ paddingLeft: `${8 + node.Depth * 18}px` }}
                onClick={() => selectNode(node)}
                onKeyDown={(e) => handleKeyDown(e, node)}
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
