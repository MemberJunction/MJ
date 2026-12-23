import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  ElementRef,
  EmbeddedViewRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { DisplayRecord } from '@memberjunction/display-core';
import {
  MJTreeController,
  type DisplayExportFormat,
  type TreeControllerConfig,
  type TreeSlotHooks,
} from '@memberjunction/display-core/dom';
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

const DEFAULT_INDENT_SIZE_PX = 20; // Default tree nesting indent width in px

/**
 * Pure L1A standalone Angular TreeView widget (`<mj-tree-view>`) — thin containment
 * shell over `@memberjunction/display-core/dom` {@link MJTreeController}.
 * Zero recreated tree rendering, zero duplicated widget CSS, zero MJ runtime deps.
 */
@Component({
  selector: 'mj-tree-view',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './tree-view.component.html',
  styleUrls: ['./tree-view.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TreeViewComponent<TData = Record<string, unknown>> implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJTreeController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;
  private nodeMap = new Map<string, TreeViewNode<TData>>();
  private suppressSelectionEmit = false;

  private nodes: TreeViewNode<TData>[] = [];
  private selectedIDs: string[] = [];
  private expandedIDs: string[] | null = null;
  private defaultExpansion: TreeViewDefaultExpansion = 'first-level';
  private selectionMode: TreeViewSelectionMode = 'single';
  private selectableTypes: TreeViewSelectableTypes = 'both';
  private showExpandCollapseAll = false;
  private enableKeyboardNavigation = true;
  private indentSize = DEFAULT_INDENT_SIZE_PX;
  private isLoading = false;
  private errorMessage: string | null = null;
  private emptyMessage = 'No items found';
  private emptyIcon = 'fa-solid fa-folder-open';
  private showIcons = true;
  private showDescriptions = false;
  private showBadges = true;
  private animateExpandCollapse = true;
  private ariaLabel = 'Tree view';

  private nodeTemplate?: TemplateRef<TreeViewNodeSlotContext<TData>>;
  private emptyTemplate?: TemplateRef<void>;
  private loadingTemplate?: TemplateRef<void>;

  @ContentChild('nodeTemplate') public ContentNodeTemplate?: TemplateRef<TreeViewNodeSlotContext<TData>>;
  @ContentChild('emptyTemplate') public ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') public ContentLoadingTemplate?: TemplateRef<void>;

  // ── Inputs (strict PascalCase, setter-driven) ───────────

  @Input()
  public set Nodes(value: TreeViewNode<TData>[]) {
    this.nodes = value ?? [];
    this.rebuildIndex();
    this.applyInitialExpansion();
    this.syncSelectionFlagsFromIDs();
    this.ensureFocusedNode();
    this.syncController();
  }
  public get Nodes(): TreeViewNode<TData>[] {
    return this.nodes;
  }

  @Input()
  public set SelectedIDs(value: string[]) {
    this.selectedIDs = value ? [...value] : [];
    this.syncSelectionFlagsFromIDs();
    if (this.controller) {
      this.suppressSelectionEmit = true;
      try {
        this.controller.SelectItems(this.selectedIDs);
      } finally {
        this.suppressSelectionEmit = false;
      }
    }
  }
  public get SelectedIDs(): string[] {
    return [...this.selectedIDs];
  }

  @Input()
  public set ExpandedIDs(value: string[] | null) {
    this.expandedIDs = value ? [...value] : null;
    this.applyInitialExpansion();
    this.syncController();
  }
  public get ExpandedIDs(): string[] | null {
    return this.expandedIDs;
  }

  @Input()
  public set DefaultExpansion(value: TreeViewDefaultExpansion) {
    if (value === this.defaultExpansion) return;
    this.defaultExpansion = value;
    this.applyInitialExpansion();
    this.syncController();
  }
  public get DefaultExpansion(): TreeViewDefaultExpansion {
    return this.defaultExpansion;
  }

  @Input()
  public set SelectionMode(value: TreeViewSelectionMode) {
    if (value === this.selectionMode) return;
    this.selectionMode = value;
    this.syncController();
  }
  public get SelectionMode(): TreeViewSelectionMode {
    return this.selectionMode;
  }

  @Input()
  public set SelectableTypes(value: TreeViewSelectableTypes) {
    if (value === this.selectableTypes) return;
    this.selectableTypes = value;
  }
  public get SelectableTypes(): TreeViewSelectableTypes {
    return this.selectableTypes;
  }

  @Input()
  public set ShowExpandCollapseAll(value: boolean) {
    if (value === this.showExpandCollapseAll) return;
    this.showExpandCollapseAll = value;
    this.syncController();
  }
  public get ShowExpandCollapseAll(): boolean {
    return this.showExpandCollapseAll;
  }

  @Input()
  public set EnableKeyboardNavigation(value: boolean) {
    if (value === this.enableKeyboardNavigation) return;
    this.enableKeyboardNavigation = value;
    this.syncController();
  }
  public get EnableKeyboardNavigation(): boolean {
    return this.enableKeyboardNavigation;
  }

  @Input()
  public set IndentSize(value: number) {
    this.indentSize = value > 0 ? value : DEFAULT_INDENT_SIZE_PX;
  }
  public get IndentSize(): number {
    return this.indentSize;
  }

  @Input()
  public set IsLoading(value: boolean) {
    if (value === this.isLoading) return;
    this.isLoading = value;
    this.cdr.markForCheck();
  }
  public get IsLoading(): boolean {
    return this.isLoading;
  }

  @Input()
  public set ErrorMessage(value: string | null) {
    if (value === this.errorMessage) return;
    this.errorMessage = value;
    this.cdr.markForCheck();
  }
  public get ErrorMessage(): string | null {
    return this.errorMessage;
  }

  @Input()
  public set EmptyMessage(value: string) {
    const next = value ?? 'No items found';
    if (next === this.emptyMessage) return;
    this.emptyMessage = next;
    this.syncController();
  }
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }

  @Input()
  public set EmptyIcon(value: string) {
    this.emptyIcon = value ?? 'fa-solid fa-folder-open';
  }
  public get EmptyIcon(): string {
    return this.emptyIcon;
  }

  @Input()
  public set ShowIcons(value: boolean) {
    if (value === this.showIcons) return;
    this.showIcons = value;
    this.syncController();
  }
  public get ShowIcons(): boolean {
    return this.showIcons;
  }

  @Input()
  public set ShowDescriptions(value: boolean) {
    if (value === this.showDescriptions) return;
    this.showDescriptions = value;
    this.syncController();
  }
  public get ShowDescriptions(): boolean {
    return this.showDescriptions;
  }

  @Input()
  public set ShowBadges(value: boolean) {
    if (value === this.showBadges) return;
    this.showBadges = value;
    this.syncController();
  }
  public get ShowBadges(): boolean {
    return this.showBadges;
  }

  @Input()
  public set AnimateExpandCollapse(value: boolean) {
    this.animateExpandCollapse = value;
  }
  public get AnimateExpandCollapse(): boolean {
    return this.animateExpandCollapse;
  }

  
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
  public set AriaLabel(value: string) {
    const next = value ?? 'Tree view';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.syncController();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set NodeTemplate(value: TemplateRef<TreeViewNodeSlotContext<TData>> | undefined) {
    const presenceChanged = Boolean(value) !== Boolean(this.nodeTemplate);
    this.nodeTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get NodeTemplate(): TemplateRef<TreeViewNodeSlotContext<TData>> | undefined {
    return this.nodeTemplate;
  }

  @Input()
  public set EmptyTemplate(value: TemplateRef<void> | undefined) {
    const presenceChanged = Boolean(value) !== Boolean(this.emptyTemplate);
    this.emptyTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get EmptyTemplate(): TemplateRef<void> | undefined {
    return this.emptyTemplate;
  }

  @Input()
  public set LoadingTemplate(value: TemplateRef<void> | undefined) {
    this.loadingTemplate = value;
    this.cdr.markForCheck();
  }
  public get LoadingTemplate(): TemplateRef<void> | undefined {
    return this.loadingTemplate;
  }

  // ── Canonical L0 Outputs ───────────────────────────────────────────────────

  @Output() public readonly BeforeNodeSelect = new EventEmitter<BeforeTreeNodeSelectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterNodeSelect = new EventEmitter<AfterTreeNodeSelectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly BeforeNodeDeselect = new EventEmitter<BeforeTreeNodeDeselectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterNodeDeselect = new EventEmitter<AfterTreeNodeDeselectEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly BeforeNodeExpand = new EventEmitter<BeforeTreeNodeExpandEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterNodeExpand = new EventEmitter<AfterTreeNodeExpandEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly BeforeNodeCollapse = new EventEmitter<BeforeTreeNodeCollapseEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterNodeCollapse = new EventEmitter<AfterTreeNodeCollapseEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly BeforeNodeClick = new EventEmitter<BeforeTreeNodeClickEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterNodeClick = new EventEmitter<AfterTreeNodeClickEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly BeforeKeyboardNavigate = new EventEmitter<BeforeTreeKeyboardNavigateEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly AfterKeyboardNavigate = new EventEmitter<AfterTreeKeyboardNavigateEventArgs<TData, TreeViewComponent<TData>>>();
  @Output() public readonly SelectionChange = new EventEmitter<TreeViewNode<TData>[]>();

  // ── Public State & Getters ─────────────────────────────────────────────────

  public SelectedNodes: TreeViewNode<TData>[] = [];
  public FocusedNode: TreeViewNode<TData> | null = null;
  public CurrentSearchText = '';

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJTreeController | null {
    return this.controller;
  }

  public get EffectiveNodeTemplate(): TemplateRef<TreeViewNodeSlotContext<TData>> | undefined {
    return this.nodeTemplate ?? this.ContentNodeTemplate;
  }

  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.emptyTemplate ?? this.ContentEmptyTemplate;
  }

  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.loadingTemplate ?? this.ContentLoadingTemplate;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyController();
  }

  // ── Imperative Public API (100% delegated to contained MJTreeController) ───

  public GetSelectedNodes(): TreeViewNode<TData>[] {
    return [...this.SelectedNodes];
  }

  public GetSelectedIDs(): string[] {
    return this.SelectedNodes.map((n) => n.ID);
  }

  public SelectItems(ids: string[], emitChange: boolean = true): void {
    const prevKey = this.GetSelectedIDs().sort().join(',');
    const targetIds = this.selectionMode === 'single' && ids.length > 0 ? [ids[0]!] : ids;
    const allowedIds = targetIds.filter((id) => {
      const node = this.nodeMap.get(id);
      return Boolean(node && this.isNodeSelectable(node));
    });

    this.selectedIDs = [...allowedIds];
    this.syncSelectionFlagsFromIDs();

    if (this.controller) {
      this.suppressSelectionEmit = true;
      try {
        this.controller.SelectItems(allowedIds);
      } finally {
        this.suppressSelectionEmit = false;
      }
    }

    const nextKey = this.GetSelectedIDs().sort().join(',');
    if (emitChange && prevKey !== nextKey) {
      this.SelectionChange.emit([...this.SelectedNodes]);
    }
  }

  public ClearSelection(): void {
    this.selectedIDs = [];
    for (const node of this.SelectedNodes) node.Selected = false;
    this.SelectedNodes = [];
    if (this.controller) {
      this.suppressSelectionEmit = true;
      try {
        this.controller.ClearSelection();
      } finally {
        this.suppressSelectionEmit = false;
      }
    }
    this.SelectionChange.emit([]);
  }

  public ExpandAll(): void {
    this.walk(this.nodes, (n) => {
      if (n.Type === 'branch') n.Expanded = true;
    });
    this.controller?.ExpandAll();
  }

  public CollapseAll(): void {
    this.walk(this.nodes, (n) => {
      if (n.Type === 'branch') n.Expanded = false;
    });
    this.controller?.CollapseAll();
  }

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
    this.syncController();
    this.controller?.ScrollToItem(id);
    return target;
  }

  public FindNode(id: string): TreeViewNode<TData> | null {
    return this.nodeMap.get(id) ?? null;
  }

  public FindNodes(predicate: (node: TreeViewNode<TData>) => boolean): TreeViewNode<TData>[] {
    const matches: TreeViewNode<TData>[] = [];
    for (const node of this.nodeMap.values()) {
      if (predicate(node)) matches.push(node);
    }
    return matches;
  }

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
    this.markMatches(this.nodes, query, caseSensitive, searchBranches, searchLeaves, searchDesc, matched);
    this.revealAncestors(this.nodes);
    this.syncController();
    this.controller?.SetSearchQuery(trimmed);
    return matched;
  }

  public ResetFilter(): void {
    this.CurrentSearchText = '';
    this.walk(this.nodes, (n) => {
      n.Visible = true;
      n.MatchesSearch = false;
    });
    this.syncController();
    this.controller?.SetSearchQuery('');
  }

  public Refresh(): void {
    this.controller?.Refresh();
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    return this.controller?.Export(format) ?? '';
  }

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

  public ApplyState(state: Partial<TreeViewState>): void {
    if (state.ExpandedIDs) {
      const set = new Set(state.ExpandedIDs);
      this.walk(this.nodes, (n) => {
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
    } else {
      this.syncController();
    }
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const ctrl = new MJTreeController({
      Records: this.flattenVisibleRecords(),
      Config: this.buildConfig(),
      KeyField: 'ID',
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.enableKeyboardNavigation,
      EmptyMessage: this.emptyMessage,
      Slots: this.buildSlots(),
    });

    this.wireControllerEvents(ctrl);
    this.controller = ctrl;
    ctrl.Mount(host);
    if (this.selectedIDs.length > 0) {
      this.suppressSelectionEmit = true;
      try {
        ctrl.SelectItems(this.selectedIDs);
      } finally {
        this.suppressSelectionEmit = false;
      }
    }
    if (this.CurrentSearchText) {
      ctrl.SetSearchQuery(this.CurrentSearchText);
    }
    this.isMounted = true;
  }

  private destroyController(): void {
    this.isMounted = false;
    this.destroyAllSlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  private handleSlotTemplateChange(presenceChanged: boolean): void {
    if (!this.isMounted || !this.controller) return;
    if (presenceChanged) {
      const snapshot = this.controller.GetState();
      this.mountController();
      this.controller?.ApplyState(snapshot);
      return;
    }
    this.controller.Refresh();
  }

  private normalizeKey(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase();
  }

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    this.controller.Update({
      Records: this.flattenVisibleRecords(),
      Config: this.buildConfig(),
      AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.enableKeyboardNavigation,
      EmptyMessage: this.emptyMessage,
    });
  }

  private buildConfig(): TreeControllerConfig {
    const collapsedIds: string[] = [];
    this.walk(this.nodes, (n) => {
      if (n.Type === 'branch' && !n.Expanded) {
        collapsedIds.push(n.ID);
      }
    });
    return {
      parentField: 'ParentID',
      nameField: 'Name',
      subtitleField: this.showDescriptions ? 'Description' : undefined,
      iconField: 'Icon',
      colorField: 'Color',
      badgeField: 'Badge',
      showToolbar: this.showExpandCollapseAll,
      showSearch: false,
      showIcons: this.showIcons,
      showBadges: this.showBadges,
      multiSelect: this.selectionMode === 'multiple',
      showCheckboxes: this.selectionMode === 'multiple',
      allowDragDropReparent: false,
      collapsedNodeIds: collapsedIds,
    };
  }

  private flattenVisibleRecords(): DisplayRecord[] {
    const out: DisplayRecord[] = [];
    const visit = (list: TreeViewNode<TData>[]): void => {
      for (const n of list) {
        if (!n.Visible) continue;
        out.push({
          ID: n.ID,
          ParentID: n.ParentID,
          Name: n.Label,
          Description: n.Description ?? '',
          Icon: n.Icon ?? '',
          Color: n.Color ?? '',
          Badge: n.Badge ?? '',
        });
        if (n.Children.length > 0) visit(n.Children);
      }
    };
    visit(this.nodes);
    return out;
  }

  private buildSlots(): Partial<TreeSlotHooks> {
    const slots: Partial<TreeSlotHooks> = {};
    if (this.EffectiveNodeTemplate) {
      slots.RenderNode = (container: HTMLElement, posNode) => {
        const tpl = this.EffectiveNodeTemplate;
        const node = this.nodeMap.get(posNode.ID);
        if (!tpl || !node) return;
        this.mountContentSlot(container, tpl, {
          $implicit: node,
          Node: node,
          IsFocused: this.normalizeKey(this.FocusedNode?.ID) === this.normalizeKey(node.ID),
        });
      };
    }
    if (this.EffectiveEmptyTemplate) {
      slots.RenderEmpty = (container: HTMLElement) => {
        const tpl = this.EffectiveEmptyTemplate;
        if (tpl) this.mountContentSlot(container, tpl, undefined);
      };
    }
    return slots;
  }

  private wireControllerEvents(ctrl: MJTreeController): void {
    ctrl.On('BeforeNodeToggle', (ev) => {
      const node = this.nodeMap.get(ev.NodeId);
      if (!node) return;
      if (ev.Collapsing) {
        const args = new BeforeTreeNodeCollapseEventArgs(this, node);
        this.BeforeNodeCollapse.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      } else {
        const args = new BeforeTreeNodeExpandEventArgs(this, node);
        this.BeforeNodeExpand.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      }
    });

    ctrl.On('AfterNodeToggle', (ev) => {
      const node = this.nodeMap.get(ev.NodeId);
      if (!node) return;
      node.Expanded = !ev.Collapsed;
      if (ev.Collapsed) {
        this.AfterNodeCollapse.emit(new AfterTreeNodeCollapseEventArgs(this, node));
      } else {
        this.AfterNodeExpand.emit(new AfterTreeNodeExpandEventArgs(this, node));
      }
    });

    ctrl.On('BeforeNodeSelect', (ev) => {
      const node = this.nodeMap.get(ev.NodeId);
      if (!node || this.selectionMode === 'none' || !this.isNodeSelectable(node)) {
        ev.Cancel = true;
        return;
      }
      if (this.selectionMode === 'multiple' && node.Selected) {
        const args = new BeforeTreeNodeDeselectEventArgs(this, node);
        this.BeforeNodeDeselect.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      } else {
        const args = new BeforeTreeNodeSelectEventArgs(this, node, this.selectionMode === 'multiple');
        this.BeforeNodeSelect.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      }
    });

    ctrl.On('AfterNodeSelect', (ev) => {
      const node = this.nodeMap.get(ev.NodeId);
      const wasSelected = node?.Selected ?? false;
      this.selectedIDs = [...ctrl.SelectedKeys];
      this.syncSelectionFlagsFromIDs();
      if (node) {
        this.FocusedNode = node;
        if (wasSelected && !node.Selected) {
          this.AfterNodeDeselect.emit(new AfterTreeNodeDeselectEventArgs(this, node, [...this.selectedIDs]));
        } else {
          this.AfterNodeSelect.emit(new AfterTreeNodeSelectEventArgs(this, node, [...this.selectedIDs]));
        }
      }
      if (!this.suppressSelectionEmit) {
        this.SelectionChange.emit([...this.SelectedNodes]);
      }
    });

    ctrl.On('AfterRefresh', () => {
      this.pruneDisconnectedSlotViews();
    });
  }

  private isNodeSelectable(node: TreeViewNode<TData>): boolean {
    if (node.Disabled) return false;
    return this.selectableTypes === 'both' || this.selectableTypes === node.Type;
  }

  private rebuildIndex(): void {
    this.nodeMap.clear();
    this.walk(this.nodes, (n) => {
      this.nodeMap.set(n.ID, n);
    });
  }

  private applyInitialExpansion(): void {
    if (this.expandedIDs) {
      const set = new Set(this.expandedIDs);
      this.walk(this.nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = set.has(n.ID);
      });
      return;
    }
    if (this.defaultExpansion === 'all') {
      this.walk(this.nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = true;
      });
    } else if (this.defaultExpansion === 'first-level') {
      this.walk(this.nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = n.Level === 0;
      });
    } else {
      this.walk(this.nodes, (n) => {
        if (n.Type === 'branch') n.Expanded = false;
      });
    }
  }

  private syncSelectionFlagsFromIDs(): void {
    const selectedSet = new Set(this.selectedIDs);
    const nextSelected: TreeViewNode<TData>[] = [];
    for (const node of this.nodeMap.values()) {
      const isSelected = selectedSet.has(node.ID) && this.isNodeSelectable(node);
      node.Selected = isSelected;
      if (isSelected) nextSelected.push(node);
    }
    this.SelectedNodes = nextSelected;
  }

  private ensureFocusedNode(): void {
    if (this.FocusedNode && this.nodeMap.has(this.FocusedNode.ID)) return;
    this.FocusedNode = this.nodes.find((n) => n.Visible) ?? null;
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

  private mountContentSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const existing = this.contentSlotViews.get(container);
    if (existing && !existing.destroyed) {
      existing.destroy();
    }
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.contentSlotViews.set(container, viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private pruneDisconnectedSlotViews(): void {
    for (const [container, view] of Array.from(this.contentSlotViews.entries())) {
      if (!container.isConnected) {
        if (!view.destroyed) view.destroy();
        this.contentSlotViews.delete(container);
      }
    }
  }

  private destroyAllSlotViews(): void {
    while (this.chromeSlotViews.length > 0) {
      const view = this.chromeSlotViews.pop();
      if (view && !view.destroyed) view.destroy();
    }
    for (const view of this.contentSlotViews.values()) {
      if (!view.destroyed) view.destroy();
    }
    this.contentSlotViews.clear();
  }
}
