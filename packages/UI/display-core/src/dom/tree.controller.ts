/**
 * Pure L1 Vanilla DOM Tree Outline Controller (`MJTreeController`).
 * Companion to `MJHierarchyController` focused on compact vertical collapsible `role="tree"`
 * lists with search auto-expansion, cancelable toggle/select/reparent events, and full
 * WCAG 2.1 AA keyboard navigation (`ArrowDown`/`ArrowUp`/`ArrowRight`/`ArrowLeft`/`Home`/`End`,
 * `Alt+ArrowUp` promote, `Alt+ArrowRight` indent).
 */

import { HierarchyLayoutEngine, type PositionedHierarchyNode } from '../engines/hierarchy-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { HierarchyViewConfigSpec } from '../types/display-config.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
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

/** Persisted Tree controller state. */
export interface TreeControllerState extends BaseDisplayControllerState<HierarchyViewConfigSpec> {
  collapsedNodeIds: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  searchQuery: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Tree controller event map. */
export interface TreeEventMap extends BaseDisplayEventMap<TreeControllerState> {
  BeforeNodeReparent: BeforeNodeReparentEventArgs;
  AfterNodeReparent: AfterNodeReparentEventArgs;
  BeforeNodeToggle: BeforeNodeToggleEventArgs;
  AfterNodeToggle: AfterNodeToggleEventArgs;
  BeforeNodeSelect: BeforeNodeSelectEventArgs;
  AfterNodeSelect: AfterNodeSelectEventArgs;
}

const DEFAULT_TREE_CONFIG: HierarchyViewConfigSpec = {
  parentField: 'ParentID',
  nameField: 'Name',
  orientation: 'left-to-right',
  nodeStyle: 'compact',
  allowDragDropReparent: true,
  collapsedNodeIds: [],
};

/** Pure L1 vanilla DOM compact Tree outline controller. */
export class MJTreeController extends BaseDisplayController<
  HierarchyViewConfigSpec,
  TreeControllerState,
  TreeEventMap
> {
  public readonly Modality = 'Tree';
  private collapsedNodeIds: Set<string>;
  private searchQuery: string = '';
  private lastNodes: PositionedHierarchyNode[] = [];

  constructor(options: BaseDisplayControllerOptions<HierarchyViewConfigSpec> = {}) {
    super(DEFAULT_TREE_CONFIG, options);
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    this.MountIfProvided(options.Container);
  }

  /** Sets the search filter, automatically expanding ancestor paths of matching items. */
  public SetSearchQuery(query: string): void {
    this.searchQuery = query;
    if (this.IsMounted) this.Refresh();
  }

  /** Collapses or expands a branch node; cancelable via `BeforeNodeToggle`. */
  public ToggleNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const collapsing = !this.collapsedNodeIds.has(nodeId);
    const before = new BeforeNodeToggleEventArgs(this, nodeId, collapsing);
    if (!this.EmitBefore('BeforeNodeToggle', before)) return false;
    if (collapsing) this.collapsedNodeIds.add(nodeId);
    else this.collapsedNodeIds.delete(nodeId);
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeToggle', new AfterNodeToggleEventArgs(this, nodeId, collapsing));
    this.Announce(`Tree node ${nodeId} ${collapsing ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  /** Selects a tree node; cancelable via `BeforeNodeSelect`. */
  public SelectNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeNodeSelectEventArgs(this, nodeId);
    if (!this.EmitBefore('BeforeNodeSelect', before)) return false;
    if (this.SelectItems([nodeId])) {
      this.EmitAfter('AfterNodeSelect', new AfterNodeSelectEventArgs(this, nodeId));
    }
    return true;
  }

  /** Reparents a tree node (cycle-safe, cancelable via `BeforeNodeReparent`). */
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
    if (!this.EmitBefore('BeforeNodeReparent', before)) return false;

    this.records[idx] = { ...rec, [parentField]: newParentId };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeReparent', new AfterNodeReparentEventArgs(this, nodeId, prevParentId, newParentId));
    this.Announce(`Moved tree node ${nodeId} under ${newParentId ?? 'root'}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedNodeIds.clear();
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    this.collapsedNodeIds = new Set(this.lastNodes.filter((n) => n.DirectChildCount > 0).map((n) => n.ID));
    super.CollapseAll();
  }

  public override GetState(): TreeControllerState {
    return {
      ...super.GetState(),
      collapsedNodeIds: Array.from(this.collapsedNodeIds),
      searchQuery: this.searchQuery,
    };
  }

  protected override OnConfigChange(): void {
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
  }

  protected override OnStateApply(state: Partial<TreeControllerState>): void {
    if (state.collapsedNodeIds) this.collapsedNodeIds = new Set(state.collapsedNodeIds);
    if (state.searchQuery !== undefined) this.searchQuery = state.searchQuery;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const parentField = this.config.parentField ?? 'ParentID';
    const nameField = this.config.nameField ?? 'Name';
    const layout = HierarchyLayoutEngine.BuildLayout(
      records.map((rec, i) => {
        const id = ResolveRecordKey(rec, this.keyField, i);
        const rawP = this.GetAllowedFieldValue(rec, parentField);
        return {
          ID: id,
          Name: this.GetAllowedFieldText(rec, nameField, id),
          ParentID: rawP != null && String(rawP).trim() ? String(rawP) : null,
        };
      }),
      {
        Orientation: 'left-to-right',
        CollapsedNodeIds: this.collapsedNodeIds,
        SearchQuery: this.searchQuery,
      },
    );
    this.lastNodes = layout.Nodes;

    const ul = CreateHtmlElement(doc, 'ul', {
      role: 'tree',
      'aria-label': this.ariaLabel,
      'data-mj-tree': 'true',
    });
    const els: HTMLElement[] = [];

    layout.Nodes.forEach((node, idx) => {
      const li = CreateHtmlElement(doc, 'li', {
        role: 'treeitem',
        'aria-level': String(node.Depth + 1),
        ...(node.DirectChildCount > 0 ? { 'aria-expanded': String(node.IsExpanded) } : {}),
        'aria-selected': String(this.IsKeySelected(node.ID)),
        'data-tree-node-id': node.ID,
        'data-matched': String(node.IsMatched),
        style: `padding-left:${node.Depth * 16}px;`,
      }, `${node.DirectChildCount > 0 ? (node.IsExpanded ? '▾ ' : '▸ ') : ''}${node.Name}`);
      this.RegisterItemElement(node.ID, li);

      this.Listen(li, 'click', () => this.SelectNode(node.ID));
      this.Listen(li, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ShouldIgnoreItemKeydown(ke)) return;
        if (ke.altKey && ke.key === 'ArrowUp' && node.ParentKey) {
          ke.preventDefault();
          const parent = layout.Nodes.find((n) => IdsEqual(n.ID, node.ParentKey));
          this.ReparentNode(node.ID, parent?.ParentKey ?? null);
        } else if (ke.altKey && ke.key === 'ArrowRight') {
          ke.preventDefault();
          const prevSib = layout.Nodes.slice(0, idx).reverse().find((n) => IdsEqual(n.ParentKey, node.ParentKey));
          if (prevSib) this.ReparentNode(node.ID, prevSib.ID);
        } else if (ke.key === 'ArrowDown') { ke.preventDefault(); MoveRovingFocus(els, idx, 1); }
        else if (ke.key === 'ArrowUp') { ke.preventDefault(); MoveRovingFocus(els, idx, -1); }
        else if (ke.key === 'Home') { ke.preventDefault(); SetRovingTabIndex(els, 0); els[0]?.focus(); }
        else if (ke.key === 'End') { ke.preventDefault(); SetRovingTabIndex(els, els.length - 1); els[els.length - 1]?.focus(); }
        else if (ke.key === 'ArrowRight' && node.DirectChildCount > 0 && !node.IsExpanded) { ke.preventDefault(); this.ToggleNode(node.ID); }
        else if (ke.key === 'ArrowLeft' && node.DirectChildCount > 0 && node.IsExpanded) { ke.preventDefault(); this.ToggleNode(node.ID); }
        else if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); this.SelectNode(node.ID); }
      });

      els.push(li);
      ul.appendChild(li);
    });

    SetRovingTabIndex(els, 0);
    content.appendChild(ul);
  }
}
