/**
 * Pure L1 Vanilla DOM Hierarchy Controller (`MJHierarchyController`).
 * Wraps L0 `HierarchyLayoutEngine` supporting `top-to-bottom`, `left-to-right`, and `radial`
 * orientations, cycle guards, path search + ancestor auto-expansion, subtree focus,
 * cancelable drag/keyboard reparent (`BeforeNodeReparent` / `AfterNodeReparent`),
 * and custom node card slot (`Slots.RenderHierarchyNode`).
 *
 * WCAG 2.1 AA keyboard equivalents:
 * - `ArrowDown` / `ArrowUp`: navigate visible nodes
 * - `ArrowRight` / `ArrowLeft`: expand / collapse node
 * - `Alt+ArrowUp`: promote node to its grandparent
 * - `Alt+ArrowRight`: indent node under its previous sibling
 * - `Enter` / `Space`: select node
 */

import {
  HierarchyLayoutEngine,
  type HierarchyLayoutResult,
  type HierarchyNodeInput,
  type PositionedHierarchyNode,
} from '../engines/hierarchy-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { HierarchyOrientation, HierarchyViewConfigSpec } from '../types/display-config.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
  WouldCreateParentCycle,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterNodeReparentEventArgs,
  AfterNodeSelectEventArgs,
  AfterNodeToggleEventArgs,
  BeforeNodeReparentEventArgs,
  BeforeNodeSelectEventArgs,
  BeforeNodeToggleEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Optional Hierarchy DOM mount slots. */
export interface HierarchySlotHooks extends DisplaySlotHooks {
  RenderHierarchyNode?: (container: HTMLElement, node: PositionedHierarchyNode) => void;
}

/** Persisted Hierarchy controller state. */
export interface HierarchyControllerState extends BaseDisplayControllerState<HierarchyViewConfigSpec> {
  orientation: HierarchyOrientation; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedNodeIds: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  focusRecordId: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  searchQuery: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Hierarchy controller event map. */
export interface HierarchyEventMap extends BaseDisplayEventMap<HierarchyControllerState> {
  BeforeNodeReparent: BeforeNodeReparentEventArgs;
  AfterNodeReparent: AfterNodeReparentEventArgs;
  BeforeNodeToggle: BeforeNodeToggleEventArgs;
  AfterNodeToggle: AfterNodeToggleEventArgs;
  BeforeNodeSelect: BeforeNodeSelectEventArgs;
  AfterNodeSelect: AfterNodeSelectEventArgs;
}

/** Construction options for {@link MJHierarchyController}. */
export interface MJHierarchyControllerOptions extends BaseDisplayControllerOptions<HierarchyViewConfigSpec> {
  Slots?: Partial<HierarchySlotHooks>;
}

const DEFAULT_HIERARCHY_CONFIG: HierarchyViewConfigSpec = {
  parentField: 'ParentID',
  nameField: 'Name',
  orientation: 'top-to-bottom',
  nodeStyle: 'card',
  allowDragDropReparent: true,
  showSearch: true,
  collapsedNodeIds: [],
};

/** Pure L1 vanilla DOM Hierarchy controller. */
export class MJHierarchyController extends BaseDisplayController<
  HierarchyViewConfigSpec,
  HierarchyControllerState,
  HierarchyEventMap
> {
  public readonly Modality = 'Hierarchy';
  private readonly hierarchySlots: Partial<HierarchySlotHooks>;
  private orientation: HierarchyOrientation;
  private collapsedNodeIds: Set<string>;
  private focusRecordId: string | null;
  private searchQuery: string = '';
  private lastLayout: HierarchyLayoutResult | null = null;
  private draggingNodeId: string | null = null;

  constructor(options: MJHierarchyControllerOptions = {}) {
    super(DEFAULT_HIERARCHY_CONFIG, options);
    this.hierarchySlots = { ...(options.Slots ?? {}) };
    this.orientation = this.config.orientation ?? 'top-to-bottom';
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    this.focusRecordId = this.config.focusRecordId ?? null;
    this.MountIfProvided(options.Container);
  }

  public get Orientation(): HierarchyOrientation {
    return this.orientation;
  }

  public set Orientation(value: HierarchyOrientation) {
    this.orientation = value;
    this.config = { ...this.config, orientation: value };
    if (this.IsMounted) this.Refresh();
  }

  public get Layout(): HierarchyLayoutResult | null {
    return this.lastLayout;
  }

  /** Sets the real-time path search query (auto-expanding matching ancestors). */
  public SetSearchQuery(query: string): void {
    this.searchQuery = query;
    if (this.IsMounted) this.Refresh();
  }

  /** Sets subtree focus root node ID. */
  public SetFocusNode(nodeId: string | null): void {
    this.focusRecordId = nodeId;
    this.config = { ...this.config, focusRecordId: nodeId };
    if (this.IsMounted) this.Refresh();
  }

  /** Collapses or expands a hierarchy node; cancelable via `BeforeNodeToggle`. */
  public ToggleNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const collapsing = !this.collapsedNodeIds.has(nodeId);
    const before = new BeforeNodeToggleEventArgs(this, nodeId, collapsing);
    if (!this.EmitBefore('BeforeNodeToggle', before)) return false;

    if (collapsing) this.collapsedNodeIds.add(nodeId);
    else this.collapsedNodeIds.delete(nodeId);
    this.config = { ...this.config, collapsedNodeIds: Array.from(this.collapsedNodeIds) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeToggle', new AfterNodeToggleEventArgs(this, nodeId, collapsing));
    this.Announce(`Node ${nodeId} ${collapsing ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  /** Selects a hierarchy node; cancelable via `BeforeNodeSelect`. */
  public SelectNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeNodeSelectEventArgs(this, nodeId);
    if (!this.EmitBefore('BeforeNodeSelect', before)) return false;
    if (this.SelectItems([nodeId])) {
      this.EmitAfter('AfterNodeSelect', new AfterNodeSelectEventArgs(this, nodeId));
    }
    return true;
  }

  /** Reparents a node under `newParentId` (cycle-safe, cancelable via `BeforeNodeReparent`). */
  public ReparentNode(nodeId: string, newParentId: string | null): boolean {
    if (this.destroyed || !this.config.allowDragDropReparent) return false;
    if (newParentId !== null && IdsEqual(nodeId, newParentId)) return false;
    const parentField = this.config.parentField ?? 'ParentID';
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), nodeId));
    if (idx < 0) return false;
    if (newParentId !== null && WouldCreateParentCycle(this.records, this.keyField, parentField, nodeId, newParentId)) {
      this.Announce(`Cannot move ${nodeId} under its own descendant ${newParentId}.`);
      return false;
    }

    const rec = this.records[idx]!;
    const rawPrev = rec[parentField];
    const prevParentId = rawPrev != null && String(rawPrev).trim() ? String(rawPrev) : null;
    if (IdsEqual(prevParentId, newParentId)) return false;

    const before = new BeforeNodeReparentEventArgs(this, nodeId, prevParentId, newParentId);
    if (!this.EmitBefore('BeforeNodeReparent', before)) {
      this.Announce(`Reparent canceled${before.CancelReason ? `: ${before.CancelReason}` : '.'}`);
      return false;
    }

    this.records[idx] = { ...rec, [parentField]: newParentId };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeReparent', new AfterNodeReparentEventArgs(this, nodeId, prevParentId, newParentId));
    this.Announce(`Moved node ${nodeId} under ${newParentId ?? 'root'}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedNodeIds.clear();
    this.config = { ...this.config, collapsedNodeIds: [] };
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    if (this.lastLayout) {
      this.collapsedNodeIds = new Set(this.lastLayout.Nodes.filter((n) => n.DirectChildCount > 0).map((n) => n.ID));
      this.config = { ...this.config, collapsedNodeIds: Array.from(this.collapsedNodeIds) };
    }
    super.CollapseAll();
  }

  public override GetState(): HierarchyControllerState {
    return {
      ...super.GetState(),
      orientation: this.orientation,
      collapsedNodeIds: Array.from(this.collapsedNodeIds),
      focusRecordId: this.focusRecordId,
      searchQuery: this.searchQuery,
    };
  }

  protected override OnConfigChange(): void {
    this.orientation = this.config.orientation ?? 'top-to-bottom';
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    this.focusRecordId = this.config.focusRecordId ?? null;
  }

  protected override OnStateApply(state: Partial<HierarchyControllerState>): void {
    if (state.orientation) this.orientation = state.orientation;
    if (state.collapsedNodeIds) this.collapsedNodeIds = new Set(state.collapsedNodeIds);
    if (state.focusRecordId !== undefined) this.focusRecordId = state.focusRecordId;
    if (state.searchQuery !== undefined) this.searchQuery = state.searchQuery;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const inputs = this.extractNodeInputs(records);
    const layout = HierarchyLayoutEngine.BuildLayout(inputs, {
      Orientation: this.orientation,
      CollapsedNodeIds: this.collapsedNodeIds,
      FocusNodeId: this.focusRecordId,
      SearchQuery: this.searchQuery,
      InitialExpandDepth: this.config.initialExpandDepth,
      NodeWidth: this.config.nodeWidth,
      NodeHeight: this.config.nodeHeight,
      SiblingSpacing: this.config.siblingSpacing,
      LevelSpacing: this.config.levelSpacing,
    });
    this.lastLayout = layout;

    const wrap = CreateHtmlElement(doc, 'div', {
      'data-mj-hierarchy': 'true',
      'data-orientation': this.orientation,
    });

    const width = Math.max(400, Math.ceil(layout.Bounds.MaxX - layout.Bounds.MinX + 120));
    const height = Math.max(300, Math.ceil(layout.Bounds.MaxY - layout.Bounds.MinY + 120));
    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: `${layout.Bounds.MinX - 60} ${layout.Bounds.MinY - 60} ${width} ${height}`,
      role: 'img',
      'aria-label': `${this.ariaLabel} hierarchy connectors`,
    });
    for (const link of layout.Links) {
      svg.appendChild(CreateSvgElement(doc, 'line', {
        x1: String(Number(link.X1.toFixed(1))),
        y1: String(Number(link.Y1.toFixed(1))),
        x2: String(Number(link.X2.toFixed(1))),
        y2: String(Number(link.Y2.toFixed(1))),
        stroke: 'var(--mj-display-hierarchy-link)',
        'stroke-width': '1.5',
      }));
    }
    wrap.appendChild(svg);

    const tree = CreateHtmlElement(doc, 'ul', { role: 'tree', 'aria-label': this.ariaLabel });
    const nodeEls: HTMLElement[] = [];

    layout.Nodes.forEach((node, idx) => {
      const li = CreateHtmlElement(doc, 'li', {
        role: 'treeitem',
        'aria-level': String(node.Depth + 1),
        ...(node.DirectChildCount > 0 ? { 'aria-expanded': String(node.IsExpanded) } : {}),
        'aria-selected': String(this.IsKeySelected(node.ID)),
        'data-node-id': node.ID,
        'data-matched': String(node.IsMatched),
        ...(this.config.allowDragDropReparent ? { draggable: 'true' } : {}),
      });
      this.RegisterItemElement(node.ID, li);

      if (this.hierarchySlots.RenderHierarchyNode) {
        this.hierarchySlots.RenderHierarchyNode(li, node);
      } else {
        li.textContent = node.Name;
      }

      if (this.config.allowDragDropReparent) {
        this.Listen(li, 'dragstart', (ev) => {
          this.draggingNodeId = node.ID;
          const de = ev as DragEvent;
          de.dataTransfer?.setData('text/plain', node.ID);
        });
        this.Listen(li, 'dragover', (ev) => {
          ev.preventDefault();
        });
        this.Listen(li, 'drop', (ev) => {
          ev.preventDefault();
          const de = ev as DragEvent;
          const draggedId = this.draggingNodeId ?? de.dataTransfer?.getData('text/plain') ?? '';
          this.draggingNodeId = null;
          if (draggedId && !IdsEqual(draggedId, node.ID)) {
            this.ReparentNode(draggedId, node.ID);
          }
        });
        this.Listen(li, 'dragend', () => {
          this.draggingNodeId = null;
        });
      }

      this.Listen(li, 'click', () => this.SelectNode(node.ID));
      this.Listen(li, 'keydown', (ev) => this.handleNodeKeydown(ev as KeyboardEvent, node, layout.Nodes, nodeEls, idx));
      nodeEls.push(li);
      tree.appendChild(li);
    });

    SetRovingTabIndex(nodeEls, 0);
    wrap.appendChild(tree);
    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} hierarchy nodes`,
        ['ID', 'Name', 'Parent', 'Depth'],
        layout.Nodes.map((n) => [n.ID, n.Name, n.ParentKey ?? '(Root)', String(n.Depth)]),
      ),
    );
    content.appendChild(wrap);
  }

  private handleNodeKeydown(
    ev: KeyboardEvent,
    node: PositionedHierarchyNode,
    allNodes: readonly PositionedHierarchyNode[],
    nodeEls: HTMLElement[],
    idx: number,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    if (ev.altKey && ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (node.ParentKey) {
        const parent = allNodes.find((n) => IdsEqual(n.ID, node.ParentKey));
        this.ReparentNode(node.ID, parent?.ParentKey ?? null);
      }
      return;
    }
    if (ev.altKey && ev.key === 'ArrowRight') {
      ev.preventDefault();
      const prevSibling = allNodes
        .slice(0, idx)
        .reverse()
        .find((n) => IdsEqual(n.ParentKey, node.ParentKey));
      if (prevSibling) this.ReparentNode(node.ID, prevSibling.ID);
      return;
    }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); MoveRovingFocus(nodeEls, idx, 1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); MoveRovingFocus(nodeEls, idx, -1); }
    else if (ev.key === 'ArrowRight' && node.DirectChildCount > 0 && !node.IsExpanded) {
      ev.preventDefault();
      this.ToggleNode(node.ID);
    } else if (ev.key === 'ArrowLeft' && node.DirectChildCount > 0 && node.IsExpanded) {
      ev.preventDefault();
      this.ToggleNode(node.ID);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      this.SelectNode(node.ID);
    }
  }

  private extractNodeInputs(records: readonly DisplayRecord[]): HierarchyNodeInput[] {
    const parentField = this.config.parentField ?? 'ParentID';
    const nameField = this.config.nameField ?? 'Name';
    const subtitleField = this.config.subtitleField;
    return records.map((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      const rawParent = this.GetAllowedFieldValue(rec, parentField);
      const subtitleVal = subtitleField ? this.GetAllowedFieldValue(rec, subtitleField) : undefined;
      return {
        ID: id,
        Name: this.GetAllowedFieldText(rec, nameField, id),
        ParentID: rawParent != null && String(rawParent).trim() ? String(rawParent) : null,
        Subtitle: subtitleVal != null ? String(subtitleVal) : undefined,
      };
    });
  }
}
