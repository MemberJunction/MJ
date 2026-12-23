/**
 * Pure L1 Vanilla DOM Hierarchy Controller (`MJHierarchyController`).
 * Lifted from `ng-hierarchy-canvas` (`packages/Angular/Generic/hierarchy-canvas`):
 * renders rich `<foreignObject>` HTML node cards (`220px × 84px`) inside a `d3.zoom()`
 * pan/zoom SVG canvas with smooth cubic Bézier SVG link curves, auto-fit viewport (`FitToView`),
 * full top toolbar (Search + match badge, Orientation switcher, Expand/Collapse All,
 * Zoom In/Out/Fit), slide-out detail drawer, cycle guards, drag-and-drop & keyboard reparenting,
 * `HierarchySlotHooks` (`RenderNodeCard`, `RenderHierarchyNode`, `RenderDetailPanel`),
 * and a mandatory screen-reader `<table>` fallback.
 *
 * WCAG 2.1 AA keyboard equivalents:
 * - `ArrowDown` / `ArrowUp`: navigate visible nodes
 * - `ArrowRight` / `ArrowLeft`: expand / collapse node
 * - `Alt+ArrowUp`: promote node to its grandparent
 * - `Alt+ArrowRight`: indent node under its previous sibling
 * - `Enter` / `Space`: select node
 */

import * as d3 from 'd3';
import {
  HierarchyLayoutEngine,
  type HierarchyLayoutResult,
  type HierarchyNodeInput,
  type PositionedHierarchyLink,
  type PositionedHierarchyNode,
} from '../engines/hierarchy-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { HierarchyOrientation, HierarchyViewConfigSpec } from '../types/display-config.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  FocusElementWithClearance,
  NextA11yId,
  OpenAccessibleModalDialog,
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
  RenderNodeCard?: (container: HTMLElement, node: PositionedHierarchyNode) => void;
  RenderDetailPanel?: (container: HTMLElement, node: PositionedHierarchyNode) => void;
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

const DEFAULT_NODE_W = 220; // Rich HTML node card width inside <foreignObject>
const DEFAULT_NODE_H = 84; // Rich HTML node card height inside <foreignObject>
const FALLBACK_VIEWPORT_W = 920; // Default viewport width when container has not yet laid out
const FALLBACK_VIEWPORT_H = 540; // Default viewport height when container has not yet laid out
const FIT_PADDING_PX = 48; // Margin around tree bounds when fitting to viewport
const MIN_ZOOM_SCALE = 0.2; // Minimum D3 zoom scale for large org charts
const MAX_ZOOM_SCALE = 2.5; // Maximum D3 zoom scale for close inspection
const MAX_AUTO_FIT_SCALE = 1.05; // Cap auto-fit zoom so small trees never render oversized
const ZOOM_BTN_STEP = 1.25; // Multiplicative step for toolbar ZoomIn / ZoomOut buttons

const DEPTH_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-color-accent-purple, var(--mj-brand-primary))',
];

const DEPTH_ICONS: readonly string[] = [
  'fa-solid fa-sitemap',
  'fa-solid fa-diagram-project',
  'fa-solid fa-folder-tree',
  'fa-solid fa-circle-dot',
];

const DEFAULT_HIERARCHY_CONFIG: HierarchyViewConfigSpec = {
  parentField: 'ParentID',
  nameField: 'Name',
  orientation: 'top-to-bottom',
  nodeStyle: 'card',
  allowDragDropReparent: true,
  showSearch: true,
  nodeWidth: DEFAULT_NODE_W,
  nodeHeight: DEFAULT_NODE_H,
  collapsedNodeIds: [],
};

/** Pure L1 vanilla DOM Hierarchy controller with rich `<foreignObject>` cards and `d3.zoom()`. */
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
  private grabbedNodeId: string | null = null;
  private restoreSearchFocus: boolean = false;
  private detailNodeId: string | null = null;
  private canvasHostEl: HTMLElement | null = null;
  private svgSelection: d3.Selection<SVGSVGElement, unknown, null, undefined> | null = null;
  private zoomLayerSelection: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown> | null = null;
  private currentTransform: d3.ZoomTransform = d3.zoomIdentity;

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
  public SetSearchQuery(query: string, fromUserInput: boolean = false): void {
    this.searchQuery = query;
    this.restoreSearchFocus = fromUserInput;
    if (this.IsMounted) this.Refresh();
    if (query.trim().length > 0 && this.lastLayout) {
      const count = this.lastLayout.MatchedNodeIds.length;
      this.Announce(`${count} matching ${count === 1 ? 'node' : 'nodes'} for "${query.trim()}".`);
    }
  }

  /** Opens an accessible "Move to" parent picker dialog invoking identical `ReparentNode` validation (D6). */
  public OpenMoveNodeDialog(nodeId: string, opener?: HTMLElement | null): void {
    if (this.destroyed || !this.rootElement || !this.lastLayout) return;
    const node = this.lastLayout.Nodes.find((n) => IdsEqual(n.ID, nodeId));
    if (!node) return;
    const doc = this.rootElement.ownerDocument;
    const allNodes = this.lastLayout.Nodes;
    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: `Move "${node.Name}" to parent`,
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => { untrackOverlay?.(); untrackOverlay = null; },
      RestoreFocus: () => this.FocusItemOrContainer(nodeId),
      RenderBody: (body, dismiss) => {
        const selId = NextA11yId('hc-move-parent');
        const field = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        field.appendChild(CreateHtmlElement(doc, 'label', { for: selId }, 'New parent'));
        const sel = CreateHtmlElement(doc, 'select', { id: selId, 'data-mj-move-parent-select': nodeId });
        const rootOpt = CreateHtmlElement(doc, 'option', { value: '' }, '(Root — top level)');
        if (!node.ParentKey) rootOpt.selected = true;
        sel.appendChild(rootOpt);
        for (const candidate of allNodes) {
          if (IdsEqual(candidate.ID, nodeId)) continue;
          const opt = CreateHtmlElement(doc, 'option', { value: candidate.ID }, candidate.Name);
          if (node.ParentKey && IdsEqual(node.ParentKey, candidate.ID)) opt.selected = true;
          sel.appendChild(opt);
        }
        field.appendChild(sel);
        body.appendChild(field);

        const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
        const moveBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
          'data-mj-move-confirm': nodeId,
        }, 'Move');
        const cancelBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-a11y-action-btn' }, 'Cancel');
        moveBtn.addEventListener('click', () => {
          const nextParent = sel.value.trim() || null;
          this.ReparentNode(nodeId, nextParent);
          dismiss();
        });
        cancelBtn.addEventListener('click', dismiss);
        footer.appendChild(moveBtn);
        footer.appendChild(cancelBtn);
        body.appendChild(footer);
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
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

  /** Opens or closes the optional slide-out node detail drawer. */
  public OpenDetailPanel(nodeId: string | null): void {
    this.detailNodeId = nodeId;
    if (this.IsMounted) this.Refresh();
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

  public override FitToView(): void {
    super.FitToView();
    this.applyFitToViewTransform();
    if (this.restoreSearchFocus) {
      this.restoreSearchFocus = false;
      const searchEl = this.contentElement?.querySelector<HTMLInputElement>('.mj-hc-search-input');
      if (searchEl) {
        searchEl.focus();
        const len = searchEl.value.length;
        try { searchEl.setSelectionRange(len, len); } catch { /* ignore */ }
      }
    }
  }

  public override ZoomIn(): void {
    super.ZoomIn();
    this.scaleCanvasBy(ZOOM_BTN_STEP);
  }

  public override ZoomOut(): void {
    super.ZoomOut();
    this.scaleCanvasBy(1 / ZOOM_BTN_STEP);
  }

  public override ResetViewport(): void {
    super.ResetViewport();
    this.applyFitToViewTransform();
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

  protected override CleanupBeforeRender(): void {
    if (this.svgSelection) {
      this.svgSelection.on('.zoom', null);
    }
    this.svgSelection = null;
    this.zoomLayerSelection = null;
    this.zoomBehavior = null;
    this.canvasHostEl = null;
  }

  protected override OnDestroyInstance(): void {
    this.CleanupBeforeRender();
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;
    const inputs = this.extractNodeInputs(records);
    const layout = HierarchyLayoutEngine.BuildLayout(inputs, {
      Orientation: this.orientation,
      CollapsedNodeIds: this.collapsedNodeIds,
      FocusNodeId: this.focusRecordId,
      SearchQuery: this.searchQuery,
      InitialExpandDepth: this.config.initialExpandDepth,
      NodeWidth: nodeW,
      NodeHeight: nodeH,
      SiblingSpacing: this.config.siblingSpacing,
      LevelSpacing: this.config.levelSpacing,
    });
    this.lastLayout = layout;

    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-hc-wrapper',
      'data-mj-hierarchy': 'true',
      'data-orientation': this.orientation,
    });

    wrap.appendChild(this.renderToolbar(doc, layout));

    const canvasHost = CreateHtmlElement(doc, 'div', { class: 'mj-hc-canvas-container' });
    this.canvasHostEl = canvasHost;

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-hc-svg',
      role: 'group',
      'aria-label': `${this.ariaLabel} (${layout.Nodes.length} nodes)`,
    });

    const svgSel = d3.select(svg);
    this.svgSelection = svgSel;
    const zoomLayer = svgSel.append('g').attr('class', 'mj-hc-zoom-layer');
    this.zoomLayerSelection = zoomLayer;

    const matchedNodeSet = new Set(layout.Nodes.filter((n) => n.IsOnMatchPath || n.IsMatched).map((n) => n.ID));

    const linksGroup = zoomLayer.append('g').attr('class', 'mj-hc-links');
    for (const link of layout.Links) {
      const isHighlight = matchedNodeSet.has(link.ParentID) && matchedNodeSet.has(link.ChildID);
      linksGroup
        .append('path')
        .attr('class', `mj-hc-link${isHighlight ? ' mj-hc-link--highlight' : ''}`)
        .attr('d', this.buildLinkPath(link, nodeW, nodeH));
    }

    const nodesGroupEl = CreateSvgElement(doc, 'g', {
      class: 'mj-hc-nodes',
      role: 'tree',
      'aria-label': this.ariaLabel,
    });
    const nodeEls: HTMLElement[] = [];

    const siblingGroups = new Map<string, PositionedHierarchyNode[]>();
    for (const n of layout.Nodes) {
      const pk = n.ParentKey ? n.ParentKey.toLowerCase() : '__root__';
      const arr = siblingGroups.get(pk) ?? [];
      arr.push(n);
      siblingGroups.set(pk, arr);
    }

    layout.Nodes.forEach((node, idx) => {
      const sibKey = node.ParentKey ? node.ParentKey.toLowerCase() : '__root__';
      const sibs = siblingGroups.get(sibKey) ?? [node];
      const posInSet = sibs.indexOf(node) + 1;
      const setSize = sibs.length;
      const isGrabbed = this.grabbedNodeId !== null && IdsEqual(this.grabbedNodeId, node.ID);
      const fo = CreateSvgElement(doc, 'foreignObject', {
        class: 'mj-hc-fo',
        x: String(Number(node.X.toFixed(1))),
        y: String(Number(node.Y.toFixed(1))),
        width: String(nodeW),
        height: String(nodeH),
      });

      const cardClasses = [
        'mj-node-card',
        this.IsKeySelected(node.ID) ? 'selected' : '',
        node.IsMatched ? 'matched' : '',
        this.focusRecordId && IdsEqual(this.focusRecordId, node.ID) ? 'focus-root' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const card = CreateHtmlElement(doc, 'div', {
        class: cardClasses,
        role: 'treeitem',
        'aria-level': String(node.Depth + 1),
        'aria-posinset': String(posInSet),
        'aria-setsize': String(setSize),
        'aria-label': node.Name,
        ...(node.DirectChildCount > 0 ? { 'aria-expanded': String(node.IsExpanded) } : {}),
        'aria-selected': String(this.IsKeySelected(node.ID)),
        'data-mj-grabbed': String(isGrabbed),
        'data-node-id': node.ID,
        'data-matched': String(node.IsMatched),
        ...(this.config.allowDragDropReparent ? { draggable: 'true' } : {}),
      });
      this.RegisterItemElement(node.ID, card);

      const customRenderer = this.hierarchySlots.RenderNodeCard ?? this.hierarchySlots.RenderHierarchyNode;
      if (customRenderer) {
        customRenderer(card, node);
      } else {
        this.populateDefaultNodeCard(doc, card, node);
      }

      if (this.config.allowDragDropReparent) {
        this.Listen(card, 'dragstart', (ev) => {
          this.draggingNodeId = node.ID;
          const de = ev as DragEvent;
          de.dataTransfer?.setData('text/plain', node.ID);
        });
        this.Listen(card, 'dragover', (ev) => {
          ev.preventDefault();
          card.classList.add('drop-target');
        });
        this.Listen(card, 'dragleave', () => {
          card.classList.remove('drop-target');
        });
        this.Listen(card, 'drop', (ev) => {
          ev.preventDefault();
          card.classList.remove('drop-target');
          const de = ev as DragEvent;
          const draggedId = this.draggingNodeId ?? de.dataTransfer?.getData('text/plain') ?? '';
          this.draggingNodeId = null;
          if (draggedId && !IdsEqual(draggedId, node.ID)) {
            this.ReparentNode(draggedId, node.ID);
          }
        });
        this.Listen(card, 'dragend', () => {
          this.draggingNodeId = null;
          card.classList.remove('drop-target');
        });
      }

      this.Listen(card, 'click', (ev) => {
        ev.stopPropagation();
        this.SelectNode(node.ID);
      });
      this.Listen(card, 'dblclick', (ev) => {
        ev.stopPropagation();
        this.OpenDetailPanel(node.ID);
      });
      this.Listen(card, 'keydown', (ev) => this.handleNodeKeydown(ev as KeyboardEvent, node, layout.Nodes, nodeEls, idx));

      nodeEls.push(card);
      fo.appendChild(card);
      nodesGroupEl.appendChild(fo);
    });

    const zoomLayerEl = zoomLayer.node();
    if (zoomLayerEl) {
      zoomLayerEl.appendChild(nodesGroupEl);
    }

    const zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([MIN_ZOOM_SCALE, MAX_ZOOM_SCALE])
      .on('zoom', (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        this.currentTransform = event.transform;
        zoomLayer.attr('transform', event.transform.toString());
      });
    this.zoomBehavior = zoomBehavior;
    svgSel.call(zoomBehavior);

    SetRovingTabIndex(nodeEls, 0);
    canvasHost.appendChild(svg);

    const detailNode = this.detailNodeId ? layout.Nodes.find((n) => IdsEqual(n.ID, this.detailNodeId)) ?? null : null;
    canvasHost.appendChild(this.renderDetailDrawer(doc, detailNode));

    wrap.appendChild(canvasHost);
    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} hierarchy nodes`,
        ['ID', 'Name', 'Parent', 'Depth'],
        layout.Nodes.map((n) => [n.ID, n.Name, n.ParentKey ?? '(Root)', String(n.Depth)]),
      ),
    );
    content.appendChild(wrap);

    this.applyFitToViewTransform();
  }

  private renderToolbar(doc: Document, layout: HierarchyLayoutResult): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-hc-toolbar',
      role: 'toolbar',
      'aria-label': 'Hierarchy controls',
    });

    if (this.config.showSearch !== false) {
      const searchBox = CreateHtmlElement(doc, 'div', { class: 'mj-hc-search' });
      searchBox.appendChild(
        CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-magnifying-glass mj-hc-search-icon', 'aria-hidden': 'true' }),
      );
      const input = CreateHtmlElement(doc, 'input', {
        type: 'search',
        class: 'mj-hc-search-input',
        placeholder: 'Search hierarchy...',
        'aria-label': 'Search hierarchy nodes',
        value: this.searchQuery,
      });
      this.Listen(input, 'input', () => {
        this.SetSearchQuery(input.value);
      });
      searchBox.appendChild(input);

      if (this.searchQuery.trim().length > 0) {
        const clearBtn = CreateHtmlElement(
          doc,
          'button',
          { type: 'button', class: 'mj-hc-clear-btn', 'aria-label': 'Clear search' },
          '×',
        );
        this.Listen(clearBtn, 'click', () => this.SetSearchQuery(''));
        searchBox.appendChild(clearBtn);
        if (layout.MatchedNodeIds.length > 0) {
          searchBox.appendChild(
            CreateHtmlElement(doc, 'span', { class: 'mj-hc-match-badge' }, `${layout.MatchedNodeIds.length} found`),
          );
        }
      }
      toolbar.appendChild(searchBox);
    }

    if (this.focusRecordId) {
      const focusedNode = layout.Nodes.find((n) => IdsEqual(n.ID, this.focusRecordId));
      const pill = CreateHtmlElement(doc, 'div', { class: 'mj-hc-focus-pill' });
      pill.appendChild(
        CreateHtmlElement(doc, 'span', undefined, `Subtree: ${focusedNode?.Name ?? this.focusRecordId}`),
      );
      const resetBtn = CreateHtmlElement(
        doc,
        'button',
        { type: 'button', class: 'mj-hc-reset-focus-btn' },
        'View Full Hierarchy',
      );
      this.Listen(resetBtn, 'click', () => this.SetFocusNode(null));
      pill.appendChild(resetBtn);
      toolbar.appendChild(pill);
    }

    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-hc-actions' });

    const orientGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-hc-seg-group',
      role: 'group',
      'aria-label': 'Layout orientation',
    });
    const orientations: ReadonlyArray<{ Value: HierarchyOrientation; Label: string; Icon: string }> = [
      { Value: 'top-to-bottom', Label: 'Top-Down', Icon: 'fa-solid fa-sitemap' },
      { Value: 'left-to-right', Label: 'Left-Right', Icon: 'fa-solid fa-diagram-project' },
      { Value: 'radial', Label: 'Radial', Icon: 'fa-solid fa-circle-nodes' },
    ];
    for (const o of orientations) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-hc-tool-btn${this.orientation === o.Value ? ' active' : ''}`,
        'aria-pressed': String(this.orientation === o.Value),
        'aria-label': `${o.Label} layout`,
        title: o.Label,
      });
      btn.appendChild(CreateHtmlElement(doc, 'i', { class: o.Icon, 'aria-hidden': 'true' }));
      this.Listen(btn, 'click', () => {
        this.Orientation = o.Value;
      });
      orientGroup.appendChild(btn);
    }
    actions.appendChild(orientGroup);
    actions.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-hc-divider', 'aria-hidden': 'true' }));

    const expandAllBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-hc-tool-btn',
      'aria-label': 'Expand all nodes',
      title: 'Expand all',
    });
    expandAllBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-folder-open', 'aria-hidden': 'true' }));
    this.Listen(expandAllBtn, 'click', () => this.ExpandAll());
    actions.appendChild(expandAllBtn);

    const collapseAllBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-hc-tool-btn',
      'aria-label': 'Collapse all nodes',
      title: 'Collapse all',
    });
    collapseAllBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-folder', 'aria-hidden': 'true' }));
    this.Listen(collapseAllBtn, 'click', () => this.CollapseAll());
    actions.appendChild(collapseAllBtn);

    actions.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-hc-divider', 'aria-hidden': 'true' }));

    const zoomButtons: ReadonlyArray<{ Icon: string; Aria: string; Action: () => void }> = [
      { Icon: 'fa-solid fa-plus', Aria: 'Zoom in', Action: () => this.ZoomIn() },
      { Icon: 'fa-solid fa-minus', Aria: 'Zoom out', Action: () => this.ZoomOut() },
      { Icon: 'fa-solid fa-expand', Aria: 'Fit hierarchy to view', Action: () => this.FitToView() },
    ];
    for (const zb of zoomButtons) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-hc-tool-btn',
        'aria-label': zb.Aria,
        title: zb.Aria,
      });
      btn.appendChild(CreateHtmlElement(doc, 'i', { class: zb.Icon, 'aria-hidden': 'true' }));
      this.Listen(btn, 'click', zb.Action);
      actions.appendChild(btn);
    }

    toolbar.appendChild(actions);
    return toolbar;
  }

  private populateDefaultNodeCard(doc: Document, card: HTMLElement, node: PositionedHierarchyNode): void {
    const accentColor = node.Color ?? DEPTH_ACCENT_TOKENS[node.Depth % DEPTH_ACCENT_TOKENS.length]!;
    const iconClass = node.Icon ?? DEPTH_ICONS[Math.min(node.Depth, DEPTH_ICONS.length - 1)]!;

    const accent = CreateHtmlElement(doc, 'div', { class: 'mj-card-accent', 'aria-hidden': 'true' });
    accent.style.background = accentColor;
    card.appendChild(accent);

    const header = CreateHtmlElement(doc, 'div', { class: 'mj-node-header' });
    const iconWrap = CreateHtmlElement(doc, 'div', { class: 'mj-node-icon', 'aria-hidden': 'true' });
    iconWrap.style.color = accentColor;
    iconWrap.appendChild(CreateHtmlElement(doc, 'i', { class: iconClass }));
    header.appendChild(iconWrap);

    const titles = CreateHtmlElement(doc, 'div', { class: 'mj-node-titles' });
    titles.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-node-name', title: node.Name }, node.Name));
    if (node.Subtitle) {
      titles.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-node-subtitle', title: node.Subtitle }, node.Subtitle));
    }
    header.appendChild(titles);
    card.appendChild(header);

    const footer = CreateHtmlElement(doc, 'div', { class: 'mj-node-footer' });
    if (node.DirectChildCount > 0) {
      const toggleBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-expand-badge${node.IsExpanded ? '' : ' collapsed'}`,
        'aria-expanded': String(node.IsExpanded),
        'aria-label': `${node.IsExpanded ? 'Collapse' : 'Expand'} ${node.Name} (${node.DirectChildCount} children)`,
        'data-mj-expand-btn': node.ID,
      });
      toggleBtn.appendChild(
        CreateHtmlElement(doc, 'span', undefined, node.IsExpanded ? `− ${node.DirectChildCount}` : `+ ${node.DirectChildCount}`),
      );
      this.Listen(toggleBtn, 'click', (ev) => {
        ev.stopPropagation();
        this.ToggleNode(node.ID);
      });
      footer.appendChild(toggleBtn);
    } else {
      footer.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-leaf-indicator' }, 'Leaf'));
    }

    const pills = CreateHtmlElement(doc, 'div', { class: 'mj-node-pills' });
    pills.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-node-pill' }, `L${node.Depth + 1}`));
    if (node.TotalDescendantCount > node.DirectChildCount) {
      pills.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-node-pill' }, `${node.TotalDescendantCount} total`));
    }
    footer.appendChild(pills);

    const nodeActions = CreateHtmlElement(doc, 'div', { class: 'mj-node-actions' });
    if (this.config.allowDragDropReparent) {
      const moveBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-node-action-btn',
        tabindex: '-1',
        'aria-label': `Move ${node.Name} to another parent`,
        'data-mj-move-to-btn': node.ID,
        title: 'Move to...',
      }, 'Move');
      this.Listen(moveBtn, 'click', (ev) => {
        ev.stopPropagation();
        this.OpenMoveNodeDialog(node.ID, moveBtn);
      });
      nodeActions.appendChild(moveBtn);
    }

    const focusBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-node-action-btn',
      tabindex: '-1',
      'aria-label': `Focus subtree ${node.Name}`,
      title: 'Focus subtree',
    });
    focusBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-crosshairs', 'aria-hidden': 'true' }));
    this.Listen(focusBtn, 'click', (ev) => {
      ev.stopPropagation();
      this.SetFocusNode(node.ID);
    });
    nodeActions.appendChild(focusBtn);

    const infoBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-node-action-btn',
      tabindex: '-1',
      'aria-label': `Inspect details for ${node.Name}`,
      title: 'Details',
    });
    infoBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-circle-info', 'aria-hidden': 'true' }));
    this.Listen(infoBtn, 'click', (ev) => {
      ev.stopPropagation();
      this.OpenDetailPanel(node.ID);
    });
    nodeActions.appendChild(infoBtn);
    footer.appendChild(nodeActions);

    card.appendChild(footer);
  }

  private renderDetailDrawer(doc: Document, node: PositionedHierarchyNode | null): HTMLElement {
    const drawer = CreateHtmlElement(doc, 'aside', {
      class: `mj-details-drawer${node ? ' open' : ''}`,
      'aria-label': 'Node details panel',
      'aria-hidden': String(!node),
    });
    if (!node) return drawer;

    const header = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-header' });
    const titles = CreateHtmlElement(doc, 'div');
    titles.appendChild(CreateHtmlElement(doc, 'h4', { class: 'mj-drawer-name' }, node.Name));
    if (node.Subtitle) {
      titles.appendChild(CreateHtmlElement(doc, 'p', { class: 'mj-drawer-subtitle' }, node.Subtitle));
    }
    header.appendChild(titles);

    const closeBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-hc-tool-btn', 'aria-label': 'Close details' },
      '×',
    );
    this.Listen(closeBtn, 'click', () => this.OpenDetailPanel(null));
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    const body = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-body' });

    const stats = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-stats' });
    const statItems: ReadonlyArray<{ Num: string; Label: string }> = [
      { Num: String(node.Depth + 1), Label: 'Level' },
      { Num: String(node.DirectChildCount), Label: 'Children' },
      { Num: String(node.TotalDescendantCount), Label: 'Subtree' },
    ];
    for (const s of statItems) {
      const card = CreateHtmlElement(doc, 'div', { class: 'mj-stat-card' });
      card.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-stat-num' }, s.Num));
      card.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-stat-label' }, s.Label));
      stats.appendChild(card);
    }
    body.appendChild(stats);

    if (this.hierarchySlots.RenderDetailPanel) {
      const slotHost = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'hierarchy-detail' });
      this.hierarchySlots.RenderDetailPanel(slotHost, node);
      body.appendChild(slotHost);
    } else {
      const rec = this.FindRecordByKey(node.ID);
      if (rec) {
        const fieldsWrap = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-fields' });
        for (const field of this.GetVisibleFields()) {
          const valText = this.GetAllowedFieldText(rec, field.Name);
          if (!valText) continue;
          const row = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-field' });
          row.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-drawer-field-key' }, field.DisplayName ?? field.Name));
          row.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-drawer-field-val' }, valText));
          fieldsWrap.appendChild(row);
        }
        body.appendChild(fieldsWrap);
      }
    }

    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-drawer-actions' });
    const focusBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-drawer-btn-primary' }, 'Focus Subtree');
    this.Listen(focusBtn, 'click', () => this.SetFocusNode(node.ID));
    actions.appendChild(focusBtn);
    body.appendChild(actions);

    drawer.appendChild(body);
    return drawer;
  }

  private buildLinkPath(link: PositionedHierarchyLink, nodeW: number, nodeH: number): string {
    if (this.orientation === 'left-to-right') {
      const sx = link.X1 + nodeW;
      const sy = link.Y1 + nodeH / 2;
      const tx = link.X2;
      const ty = link.Y2 + nodeH / 2;
      const mx = (sx + tx) / 2;
      return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${mx.toFixed(1)} ${sy.toFixed(1)}, ${mx.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    }
    if (this.orientation === 'radial') {
      const sx = link.X1 + nodeW / 2;
      const sy = link.Y1 + nodeH / 2;
      const tx = link.X2 + nodeW / 2;
      const ty = link.Y2 + nodeH / 2;
      return `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    }
    const sx = link.X1 + nodeW / 2;
    const sy = link.Y1 + nodeH;
    const tx = link.X2 + nodeW / 2;
    const ty = link.Y2;
    const my = (sy + ty) / 2;
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${my.toFixed(1)}, ${tx.toFixed(1)} ${my.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
  }

  private applyFitToViewTransform(): void {
    if (!this.lastLayout || this.lastLayout.Nodes.length === 0 || !this.zoomLayerSelection) return;
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of this.lastLayout.Nodes) {
      if (n.X < minX) minX = n.X;
      if (n.Y < minY) minY = n.Y;
      if (n.X + nodeW > maxX) maxX = n.X + nodeW;
      if (n.Y + nodeH > maxY) maxY = n.Y + nodeH;
    }

    const { Width, Height } = this.getViewportSize();
    const availW = Math.max(120, Width - FIT_PADDING_PX * 2);
    const availH = Math.max(120, Height - FIT_PADDING_PX * 2);
    const treeW = Math.max(1, maxX - minX);
    const treeH = Math.max(1, maxY - minY);
    const scale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_AUTO_FIT_SCALE, Math.min(availW / treeW, availH / treeH)));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const tx = Width / 2 - centerX * scale;
    const ty = Height / 2 - centerY * scale;

    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale));
  }

  private scaleCanvasBy(factor: number): void {
    const { Width, Height } = this.getViewportSize();
    const nextK = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, this.currentTransform.k * factor));
    const ratio = nextK / this.currentTransform.k;
    const tx = Width / 2 - (Width / 2 - this.currentTransform.x) * ratio;
    const ty = Height / 2 - (Height / 2 - this.currentTransform.y) * ratio;
    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(nextK));
  }

  private applyTransform(transform: d3.ZoomTransform): void {
    this.currentTransform = transform;
    if (this.zoomLayerSelection) {
      this.zoomLayerSelection.attr('transform', transform.toString());
    }
    if (this.svgSelection && this.zoomBehavior) {
      this.svgSelection.property('__zoom', transform);
    }
  }

  private getViewportSize(): { Width: number; Height: number } {
    const rect = this.canvasHostEl?.getBoundingClientRect?.();
    return {
      Width: rect && rect.width > 50 ? rect.width : this.canvasHostEl?.clientWidth || FALLBACK_VIEWPORT_W,
      Height: rect && rect.height > 50 ? rect.height : this.canvasHostEl?.clientHeight || FALLBACK_VIEWPORT_H,
    };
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
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      MoveRovingFocus(nodeEls, idx, 1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      MoveRovingFocus(nodeEls, idx, -1);
    } else if (ev.key === 'ArrowRight' && node.DirectChildCount > 0 && !node.IsExpanded) {
      ev.preventDefault();
      this.ToggleNode(node.ID);
    } else if (ev.key === 'ArrowLeft' && node.DirectChildCount > 0 && node.IsExpanded) {
      ev.preventDefault();
      this.ToggleNode(node.ID);
    } else if ((ev.key === 'f' || ev.key === 'F') && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      this.SetFocusNode(node.ID);
      this.Announce(`Focused subtree for ${node.Name}.`);
    } else if ((ev.key === 'i' || ev.key === 'I') && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      this.OpenDetailPanel(node.ID);
      this.Announce(`Opened details for ${node.Name}.`);
    } else if ((ev.key === 'm' || ev.key === 'M') && this.config.allowDragDropReparent && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      this.OpenMoveNodeDialog(node.ID, nodeEls[idx] ?? null);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      if (this.config.allowDragDropReparent && ev.shiftKey && !this.grabbedNodeId) {
        this.grabbedNodeId = node.ID;
        this.RequestFocusKey(node.ID);
        this.Refresh();
        this.Announce(`Picked up ${node.Name}. Use Up or Down arrow to choose target parent, Space to drop, Escape to cancel.`);
      } else if (this.grabbedNodeId) {
        const movingId = this.grabbedNodeId;
        this.grabbedNodeId = null;
        if (!IdsEqual(movingId, node.ID)) {
          this.RequestFocusKey(movingId);
          this.ReparentNode(movingId, node.ID);
        } else {
          this.RequestFocusKey(movingId);
          this.Refresh();
          this.Announce(`Dropped ${node.Name} in place.`);
        }
      } else {
        this.SelectNode(node.ID);
      }
    } else if (ev.key === 'Escape' && this.grabbedNodeId) {
      ev.preventDefault();
      ev.stopPropagation();
      const canceledId = this.grabbedNodeId;
      this.grabbedNodeId = null;
      this.RequestFocusKey(canceledId);
      this.Refresh();
      this.Announce('Reparent canceled.');
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      this.SelectNode(node.ID);
    }
  }

  private extractNodeInputs(records: readonly DisplayRecord[]): HierarchyNodeInput[] {
    const parentField = this.config.parentField ?? 'ParentID';
    const nameField = this.config.nameField ?? 'Name';
    const subtitleField = this.config.subtitleField;
    const iconField = this.config.iconField;
    const colorField = this.config.colorField;

    return records.map((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      const rawParent = this.GetAllowedFieldValue(rec, parentField);
      const subtitleVal = subtitleField ? this.GetAllowedFieldValue(rec, subtitleField) : undefined;
      const iconVal = iconField ? this.GetAllowedFieldValue(rec, iconField) : undefined;
      const colorVal = colorField ? this.GetAllowedFieldValue(rec, colorField) : undefined;
      return {
        ID: id,
        Name: this.GetAllowedFieldText(rec, nameField, id),
        ParentID: rawParent != null && String(rawParent).trim() ? String(rawParent) : null,
        Subtitle: subtitleVal != null && String(subtitleVal).trim() ? String(subtitleVal) : undefined,
        Icon: iconVal != null && String(iconVal).trim() ? String(iconVal) : undefined,
        Color: colorVal != null && String(colorVal).trim() ? String(colorVal) : undefined,
      };
    });
  }
}
