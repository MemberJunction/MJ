import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  EventEmitter,
  HostListener,
  Input,
  Output,
  TemplateRef,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AfterTreeKeyboardNavigateEventArgs,
  AfterTreeNodeClickEventArgs,
  AfterTreeNodeCollapseEventArgs,
  AfterTreeNodeDeselectEventArgs,
  AfterTreeNodeExpandEventArgs,
  AfterTreeNodeSelectEventArgs,
  BeforeTreeKeyboardNavigateEventArgs,
  BeforeTreeNodeClickEventArgs,
  BeforeTreeNodeCollapseEventArgs,
  BeforeTreeNodeDeselectEventArgs,
  BeforeTreeNodeExpandEventArgs,
  BeforeTreeNodeSelectEventArgs,
} from './tree-view.events';
import type {
  TreeViewDefaultExpansion,
  TreeViewFilterOptions,
  TreeViewNode,
  TreeViewNodeSlotContext,
  TreeViewSelectableTypes,
  TreeViewSelectionMode,
  TreeViewState,
} from './tree-view.types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Case-insensitive UUID equality helper preserving exact matching for non-UUID IDs (zero `@memberjunction/global` dep). */
function idsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return UUID_PATTERN.test(a) && UUID_PATTERN.test(b) && a.toLowerCase() === b.toLowerCase();
}

/**
 * Pure L1A standalone Angular TreeView widget (`<mj-tree-view>`).
 * Zero MemberJunction runtime dependencies. Implements full WAI-ARIA TreeView
 * keyboard navigation (`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Home`/`End`/
 * `Enter`/`Space`/`*` expand siblings + type-ahead), roving tabindex, live announcements,
 * canonical `MJCancellableEventArgs` events, and `TemplateRef` slots.
 */
@Component({
  selector: 'mj-tree-view',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './tree-view.component.html',
  styleUrls: ['./tree-view.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TreeViewComponent<TData = Record<string, unknown>> {
  private readonly cdr = inject(ChangeDetectorRef);

  // ---- Data Inputs ----
  private _nodes: TreeViewNode<TData>[] = [];
  @Input()
  public get Nodes(): TreeViewNode<TData>[] {
    return this._nodes;
  }
  public set Nodes(value: TreeViewNode<TData>[]) {
    this._nodes = value ?? [];
    this.rebuildIndex();
    this.applyInitialExpansion();
    this.syncSelectionFromIDs();
    this.ensureFocusedNode();
    this.cdr.markForCheck();
  }

  private _selectedIDs: string[] = [];
  @Input()
  public get SelectedIDs(): string[] {
    return this._selectedIDs;
  }
  public set SelectedIDs(value: string[]) {
    this._selectedIDs = value ?? [];
    this.syncSelectionFromIDs();
    this.cdr.markForCheck();
  }

  @Input() ExpandedIDs: string[] | null = null;
  @Input() DefaultExpansion: TreeViewDefaultExpansion = 'first-level';
  @Input() SelectionMode: TreeViewSelectionMode = 'single';
  @Input() SelectableTypes: TreeViewSelectableTypes = 'both';
  @Input() ShowExpandCollapseAll: boolean = false;
  @Input() EnableKeyboardNavigation: boolean = true;
  @Input() IndentSize: number = 20;
  @Input() IsLoading: boolean = false;
  @Input() ErrorMessage: string | null = null;
  @Input() EmptyMessage: string = 'No items found';
  @Input() EmptyIcon: string = 'fa-solid fa-folder-open';
  @Input() ShowIcons: boolean = true;
  @Input() ShowDescriptions: boolean = false;
  @Input() ShowBadges: boolean = true;
  @Input() AnimateExpandCollapse: boolean = true;
  @Input() AriaLabel: string = 'Tree view';

  // ---- TemplateRef Slots ----
  @Input() NodeTemplate?: TemplateRef<TreeViewNodeSlotContext<TData>>;
  @Input() EmptyTemplate?: TemplateRef<void>;
  @Input() LoadingTemplate?: TemplateRef<void>;
  @ContentChild('nodeTemplate') ContentNodeTemplate?: TemplateRef<TreeViewNodeSlotContext<TData>>;
  @ContentChild('emptyTemplate') ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') ContentLoadingTemplate?: TemplateRef<void>;

  // ---- Canonical L0 Outputs ----
  @Output() BeforeNodeSelect = new EventEmitter<BeforeTreeNodeSelectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterNodeSelect = new EventEmitter<AfterTreeNodeSelectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() BeforeNodeDeselect = new EventEmitter<BeforeTreeNodeDeselectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterNodeDeselect = new EventEmitter<AfterTreeNodeDeselectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() BeforeNodeExpand = new EventEmitter<BeforeTreeNodeExpandEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterNodeExpand = new EventEmitter<AfterTreeNodeExpandEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() BeforeNodeCollapse = new EventEmitter<BeforeTreeNodeCollapseEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterNodeCollapse = new EventEmitter<AfterTreeNodeCollapseEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() BeforeNodeClick = new EventEmitter<BeforeTreeNodeClickEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterNodeClick = new EventEmitter<AfterTreeNodeClickEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() BeforeKeyboardNavigate = new EventEmitter<BeforeTreeKeyboardNavigateEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() AfterKeyboardNavigate = new EventEmitter<AfterTreeKeyboardNavigateEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() SelectionChange = new EventEmitter<TreeViewNode<TData>[]>();

  // ---- Public State ----
  public SelectedNodes: TreeViewNode<TData>[] = [];
  public FocusedNode: TreeViewNode<TData> | null = null;
  public CurrentSearchText: string = '';
  public LiveAnnouncement: string = '';

  private nodeMap = new Map<string, TreeViewNode<TData>>();
  private typeAheadBuffer: string = '';
  private typeAheadTimer?: ReturnType<typeof setTimeout>;

  public get EffectiveNodeTemplate(): TemplateRef<TreeViewNodeSlotContext<TData>> | undefined {
    return this.NodeTemplate ?? this.ContentNodeTemplate;
  }

  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.EmptyTemplate ?? this.ContentEmptyTemplate;
  }

  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.LoadingTemplate ?? this.ContentLoadingTemplate;
  }

  // ---- Imperative Public API ----

  /** Returns copies of currently selected nodes. */
  public GetSelectedNodes(): TreeViewNode<TData>[] {
    return [...this.SelectedNodes];
  }

  /** Returns IDs of currently selected nodes. */
  public GetSelectedIDs(): string[] {
    return this.SelectedNodes.map((n) => n.ID);
  }

  /** Selects nodes by ID, honoring selection mode and selectable types. */
  public SelectItems(ids: string[], emitChange: boolean = true): void {
    const prevKey = this.GetSelectedIDs().sort().join(',');
    const targetIds = this.SelectionMode === 'single' && ids.length > 0 ? [ids[0]] : ids;
    const prevSelected = [...this.SelectedNodes];
    this.SelectedNodes = [];
    for (const id of targetIds) {
      const node = this.nodeMap.get(id);
      if (node && this.isNodeSelectable(node)) {
        node.Selected = true;
        this.SelectedNodes.push(node);
      }
    }
    for (const prev of prevSelected) {
      if (!this.SelectedNodes.includes(prev)) prev.Selected = false;
    }
    this._selectedIDs = this.GetSelectedIDs();
    const nextKey = this._selectedIDs.slice().sort().join(',');
    if (emitChange && prevKey !== nextKey) {
      this.SelectionChange.emit([...this.SelectedNodes]);
    }
    this.cdr.markForCheck();
  }

  /** Clears all selected nodes. */
  public ClearSelection(): void {
    for (const node of this.SelectedNodes) node.Selected = false;
    this.SelectedNodes = [];
    this._selectedIDs = [];
    this.SelectionChange.emit([]);
    this.announce('Tree selection cleared.');
    this.cdr.markForCheck();
  }

  /** Expands every branch node in the tree. */
  public ExpandAll(): void {
    this.walk(this._nodes, (n) => {
      if (n.Type === 'branch') n.Expanded = true;
    });
    this.announce('Expanded all tree branches.');
    this.cdr.markForCheck();
  }

  /** Collapses every branch node in the tree. */
  public CollapseAll(): void {
    this.walk(this._nodes, (n) => {
      if (n.Type === 'branch') n.Expanded = false;
    });
    this.announce('Collapsed all tree branches.');
    this.cdr.markForCheck();
  }

  /** Expands all ancestors of a node and returns the target node if found. */
  public ExpandToNode(id: string): TreeViewNode<TData> | null {
    const target = this.nodeMap.get(id);
    if (!target) return null;
    let cur: TreeViewNode<TData> | undefined = target;
    while (cur?.ParentID) {
      const parent = this.nodeMap.get(cur.ParentID);
      if (!parent) break;
      parent.Expanded = true;
      cur = parent;
    }
    this.FocusedNode = target;
    this.cdr.markForCheck();
    return target;
  }

  /** Looks up a node by ID in O(1). */
  public FindNode(id: string): TreeViewNode<TData> | null {
    return this.nodeMap.get(id) ?? null;
  }

  /** Returns all nodes matching a predicate. */
  public FindNodes(predicate: (node: TreeViewNode<TData>) => boolean): TreeViewNode<TData>[] {
    const matches: TreeViewNode<TData>[] = [];
    for (const node of this.nodeMap.values()) {
      if (predicate(node)) matches.push(node);
    }
    return matches;
  }

  /** Filters nodes by search text, expanding ancestor paths of matches. */
  public Filter(searchText: string, options: TreeViewFilterOptions = {}): TreeViewNode<TData>[] {
    const trimmed = searchText.trim();
    this.CurrentSearchText = trimmed;
    if (!trimmed) {
      this.ResetFilter();
      return [];
    }
    const caseSensitive = options.CaseSensitive ?? false;
    const searchBranches = options.SearchBranches ?? true;
    const searchLeaves = options.SearchLeaves ?? true;
    const searchDesc = options.SearchDescription ?? false;
    const query = caseSensitive ? trimmed : trimmed.toLowerCase();
    const matched: TreeViewNode<TData>[] = [];
    this.markMatches(this._nodes, query, caseSensitive, searchBranches, searchLeaves, searchDesc, matched);
    this.revealAncestors(this._nodes);
    this.announce(`${matched.length} matching tree item${matched.length === 1 ? '' : 's'}.`);
    this.cdr.markForCheck();
    return matched;
  }

  /** Clears active search filtering and restores visibility on all nodes. */
  public ResetFilter(): void {
    this.CurrentSearchText = '';
    this.walk(this._nodes, (n) => {
      n.Visible = true;
      n.MatchesSearch = false;
    });
    this.cdr.markForCheck();
  }

  /** Returns a serializable snapshot of selection, expansion, focus, and search. */
  public GetState(): TreeViewState {
    const expanded: string[] = [];
    for (const node of this.nodeMap.values()) {
      if (node.Expanded) expanded.push(node.ID);
    }
    return {
      SelectedIDs: this.GetSelectedIDs(),
      ExpandedIDs: expanded,
      FocusedID: this.FocusedNode?.ID ?? null,
      SearchText: this.CurrentSearchText,
    };
  }

  /** Restores a previously saved tree state snapshot. */
  public ApplyState(state: Partial<TreeViewState>): void {
    if (state.ExpandedIDs) {
      const set = new Set(state.ExpandedIDs);
      this.walk(this._nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = set.has(n.ID);
      });
    }
    if (state.SelectedIDs) {
      this.SelectItems(state.SelectedIDs, false);
    }
    if (state.FocusedID) {
      this.FocusedNode = this.nodeMap.get(state.FocusedID) ?? this.FocusedNode;
    }
    if (state.SearchText !== undefined) {
      this.Filter(state.SearchText);
    }
    this.cdr.markForCheck();
  }

  // ---- Template Interaction Handlers ----

  public OnNodeClick(node: TreeViewNode<TData>, event: MouseEvent): void {
    const before = new BeforeTreeNodeClickEventArgs(this, node, event);
    this.BeforeNodeClick.emit(before);
    if (before.Cancel) return;
    this.FocusedNode = node;
    if (this.SelectionMode !== 'none' && this.isNodeSelectable(node)) {
      this.toggleSelection(node, event.ctrlKey || event.metaKey);
    }
    this.AfterNodeClick.emit(new AfterTreeNodeClickEventArgs(this, node, event));
    this.cdr.markForCheck();
  }

  public OnToggleClick(node: TreeViewNode<TData>, event: MouseEvent): void {
    event.stopPropagation();
    if (node.Expanded) this.collapseNode(node);
    else this.expandNode(node);
  }

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this.EnableKeyboardNavigation) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.mj-tv-toolbar, button, select, a, input, textarea') !== null) {
      return;
    }
    const visible = this.getVisibleNodes(this._nodes);
    if (visible.length === 0) return;

    const current = this.FocusedNode ?? visible[0];
    const index = visible.indexOf(current);
    const nextTarget = this.handleNavKey(event, current, visible, index);
    if (nextTarget && nextTarget !== this.FocusedNode) {
      const before = new BeforeTreeKeyboardNavigateEventArgs(this, event.key, this.FocusedNode, nextTarget);
      this.BeforeKeyboardNavigate.emit(before);
      if (!before.Cancel) {
        const previous = this.FocusedNode;
        this.FocusedNode = nextTarget;
        this.AfterKeyboardNavigate.emit(new AfterTreeKeyboardNavigateEventArgs(this, event.key, previous, nextTarget));
        this.announce(`${nextTarget.Label}${nextTarget.Type === 'branch' ? (nextTarget.Expanded ? ', expanded' : ', collapsed') : ''}`);
      }
      this.cdr.markForCheck();
    }
  }

  public GetTabIndex(node: TreeViewNode<TData>): number {
    return idsEqual(this.FocusedNode?.ID ?? null, node.ID) ? 0 : -1;
  }

  public GetVisibleSiblingsCount(node: TreeViewNode<TData>): number {
    const siblings = node.ParentID ? this.nodeMap.get(node.ParentID)?.Children ?? [] : this._nodes;
    return siblings.filter((s) => s.Visible).length;
  }

  public GetPositionInSet(node: TreeViewNode<TData>): number {
    const siblings = node.ParentID ? this.nodeMap.get(node.ParentID)?.Children ?? [] : this._nodes;
    const visibleSiblings = siblings.filter((s) => s.Visible);
    return Math.max(1, visibleSiblings.indexOf(node) + 1);
  }

  // ---- Private Helpers ----

  private handleNavKey(
    event: KeyboardEvent,
    current: TreeViewNode<TData>,
    visible: TreeViewNode<TData>[],
    index: number,
  ): TreeViewNode<TData> | null {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        return index < visible.length - 1 ? visible[index + 1] : current;
      case 'ArrowUp':
        event.preventDefault();
        return index > 0 ? visible[index - 1] : current;
      case 'ArrowRight':
        event.preventDefault();
        if (current.Type === 'branch' && current.Children.length > 0) {
          if (!current.Expanded) {
            this.expandNode(current);
            return current;
          }
          return current.Children.find((c) => c.Visible) ?? current;
        }
        return current;
      case 'ArrowLeft':
        event.preventDefault();
        if (current.Type === 'branch' && current.Expanded) {
          this.collapseNode(current);
          return current;
        }
        return current.ParentID ? this.nodeMap.get(current.ParentID) ?? current : current;
      case 'Home':
        event.preventDefault();
        return visible[0];
      case 'End':
        event.preventDefault();
        return visible[visible.length - 1];
      case '*':
        event.preventDefault();
        this.expandAllSiblings(current);
        return current;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (this.SelectionMode !== 'none' && this.isNodeSelectable(current)) {
          this.toggleSelection(current, event.ctrlKey || event.metaKey);
        }
        return current;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          return this.handleTypeAhead(event.key, visible, index);
        }
        return null;
    }
  }

  private handleTypeAhead(ch: string, visible: TreeViewNode<TData>[], startIndex: number): TreeViewNode<TData> | null {
    clearTimeout(this.typeAheadTimer);
    this.typeAheadBuffer += ch.toLowerCase();
    this.typeAheadTimer = setTimeout(() => {
      this.typeAheadBuffer = '';
    }, 500);
    const ordered = [...visible.slice(startIndex + 1), ...visible.slice(0, startIndex + 1)];
    return ordered.find((n) => n.Label.toLowerCase().startsWith(this.typeAheadBuffer)) ?? null;
  }

  private expandAllSiblings(node: TreeViewNode<TData>): void {
    const siblings = node.ParentID ? this.nodeMap.get(node.ParentID)?.Children ?? [] : this._nodes;
    for (const sib of siblings) {
      if (sib.Type === 'branch' && sib.Children.length > 0 && !sib.Expanded) {
        this.expandNode(sib);
      }
    }
  }

  private expandNode(node: TreeViewNode<TData>): void {
    const before = new BeforeTreeNodeExpandEventArgs(this, node);
    this.BeforeNodeExpand.emit(before);
    if (before.Cancel) return;
    node.Expanded = true;
    this.AfterNodeExpand.emit(new AfterTreeNodeExpandEventArgs(this, node));
    this.announce(`Expanded ${node.Label}.`);
    this.cdr.markForCheck();
  }

  private collapseNode(node: TreeViewNode<TData>): void {
    const before = new BeforeTreeNodeCollapseEventArgs(this, node);
    this.BeforeNodeCollapse.emit(before);
    if (before.Cancel) return;
    node.Expanded = false;
    this.AfterNodeCollapse.emit(new AfterTreeNodeCollapseEventArgs(this, node));
    this.announce(`Collapsed ${node.Label}.`);
    this.cdr.markForCheck();
  }

  private toggleSelection(node: TreeViewNode<TData>, isAdditive: boolean): void {
    if (this.SelectionMode === 'multiple' && isAdditive && node.Selected) {
      const before = new BeforeTreeNodeDeselectEventArgs(this, node);
      this.BeforeNodeDeselect.emit(before);
      if (before.Cancel) return;
      node.Selected = false;
      this.SelectedNodes = this.SelectedNodes.filter((n) => n !== node);
      this._selectedIDs = this.GetSelectedIDs();
      this.AfterNodeDeselect.emit(new AfterTreeNodeDeselectEventArgs(this, node, [...this._selectedIDs]));
      this.SelectionChange.emit([...this.SelectedNodes]);
      return;
    }

    const before = new BeforeTreeNodeSelectEventArgs(this, node, this.SelectionMode === 'multiple' && isAdditive);
    this.BeforeNodeSelect.emit(before);
    if (before.Cancel) return;

    if (this.SelectionMode === 'single' || !isAdditive) {
      for (const prev of this.SelectedNodes) prev.Selected = false;
      this.SelectedNodes = [];
    }
    node.Selected = true;
    if (!this.SelectedNodes.includes(node)) this.SelectedNodes.push(node);
    this._selectedIDs = this.GetSelectedIDs();
    this.AfterNodeSelect.emit(new AfterTreeNodeSelectEventArgs(this, node, [...this._selectedIDs]));
    this.SelectionChange.emit([...this.SelectedNodes]);
    this.announce(`Selected ${node.Label}.`);
  }

  private isNodeSelectable(node: TreeViewNode<TData>): boolean {
    if (node.Disabled) return false;
    return this.SelectableTypes === 'both' || this.SelectableTypes === node.Type;
  }

  private rebuildIndex(): void {
    this.nodeMap.clear();
    this.walk(this._nodes, (n) => {
      this.nodeMap.set(n.ID, n);
    });
  }

  private applyInitialExpansion(): void {
    if (this.ExpandedIDs) {
      const set = new Set(this.ExpandedIDs);
      this.walk(this._nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = set.has(n.ID);
      });
      return;
    }
    if (this.DefaultExpansion === 'all') {
      this.walk(this._nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = true;
      });
    } else if (this.DefaultExpansion === 'first-level') {
      this.walk(this._nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = n.Level === 0;
      });
    }
  }

  private syncSelectionFromIDs(): void {
    if (this._selectedIDs.length === 0 && this.SelectedNodes.length === 0) return;
    this.SelectItems(this._selectedIDs, false);
  }

  private ensureFocusedNode(): void {
    if (this.FocusedNode && this.nodeMap.has(this.FocusedNode.ID)) return;
    this.FocusedNode = this._nodes.find((n) => n.Visible) ?? null;
  }

  private getVisibleNodes(nodes: TreeViewNode<TData>[]): TreeViewNode<TData>[] {
    const out: TreeViewNode<TData>[] = [];
    for (const node of nodes) {
      if (!node.Visible) continue;
      out.push(node);
      if (node.Type === 'branch' && node.Expanded && node.Children.length > 0) {
        out.push(...this.getVisibleNodes(node.Children));
      }
    }
    return out;
  }

  private markMatches(
    nodes: TreeViewNode<TData>[],
    query: string,
    caseSensitive: boolean,
    searchBranches: boolean,
    searchLeaves: boolean,
    searchDesc: boolean,
    out: TreeViewNode<TData>[],
  ): void {
    for (const node of nodes) {
      const typeAllowed = (node.Type === 'branch' && searchBranches) || (node.Type === 'leaf' && searchLeaves);
      const label = caseSensitive ? node.Label : node.Label.toLowerCase();
      const desc = searchDesc && node.Description ? (caseSensitive ? node.Description : node.Description.toLowerCase()) : '';
      const matched = typeAllowed && (label.includes(query) || desc.includes(query));
      node.MatchesSearch = matched;
      node.Visible = matched;
      if (matched) out.push(node);
      if (node.Children.length > 0) {
        this.markMatches(node.Children, query, caseSensitive, searchBranches, searchLeaves, searchDesc, out);
      }
    }
  }

  private revealAncestors(nodes: TreeViewNode<TData>[]): boolean {
    let anyVisible = false;
    for (const node of nodes) {
      const childVisible = node.Children.length > 0 ? this.revealAncestors(node.Children) : false;
      if (childVisible) {
        node.Visible = true;
        node.Expanded = true;
      }
      if (node.Visible) anyVisible = true;
    }
    return anyVisible;
  }

  private walk(nodes: TreeViewNode<TData>[], fn: (node: TreeViewNode<TData>) => void): void {
    for (const node of nodes) {
      fn(node);
      if (node.Children.length > 0) this.walk(node.Children, fn);
    }
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
  }
}
