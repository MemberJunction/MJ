/**
 * Pure L1 Vanilla DOM Hierarchy Controller (`MJHierarchyController`).
 *
 * Delegates TB/LR placement, explicit Department/Division group sizing,
 * obstacle-avoiding orthogonal link routing, viewport pan/zoom/fit math, and
 * standalone SVG / browser Canvas 2D PNG exports to `@memberjunction/diagram-core`
 * while preserving radial and focus semantics, rich `<foreignObject>` HTML node
 * cards, custom `HierarchySlotHooks`, drag & keyboard reparenting, slide-out
 * detail drawer, and WCAG 2.1 AA accessibility (§5.6).
 */

import type { DiagramViewport } from '@memberjunction/diagram-core';
import type { DiagramPngExportOptions } from '@memberjunction/diagram-core/dom';
import {
  AreHierarchyGroupDescriptorsEqual,
  BuildRadialHierarchyLinkPath,
  CenterHierarchyViewportOnNode,
  ComputeHierarchyFitViewport,
  HIERARCHY_DEPTH_ACCENT_TOKENS,
  FormatDiagramViewportTransform,
  HierarchyLayoutEngine,
  ZoomHierarchyViewportAtPoint,
  type HierarchyGroupDescriptor,
  type HierarchyLayoutResult,
  type HierarchyNodeInput,
  type PositionedHierarchyGroup,
  type PositionedHierarchyLink,
  type PositionedHierarchyNode,
} from '../engines/hierarchy-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import {
  SchemaFieldsToExportColumns,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';
import type { HierarchyOrientation, HierarchyViewConfigSpec } from '../types/display-config.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  MoveRovingFocus,
  NextA11yId,
  OpenAccessibleModalDialog,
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
  AfterExportEventArgs,
  AfterNodeReparentEventArgs,
  AfterNodeSelectEventArgs,
  AfterNodeToggleEventArgs,
  AfterViewportChangeEventArgs,
  BeforeExportEventArgs,
  BeforeNodeReparentEventArgs,
  BeforeNodeSelectEventArgs,
  BeforeNodeToggleEventArgs,
  BeforeViewportChangeEventArgs,
  type BaseDisplayEventMap,
  type DisplayExportFormat,
} from './dom-events.js';
import {
  BuildHierarchyExportFileName,
  BuildHierarchyExportScene,
  DownloadHierarchyExportFile,
  ExportHierarchyAsPng,
  ExportHierarchyAsSvg,
  ResolveHierarchyExportTheme,
  type HierarchyExportOptions,
  type HierarchyPngExportResult,
  type HierarchySvgExportResult,
} from './hierarchy-export.js';

export {
  BuildHierarchyExportFileName,
  BuildHierarchyExportScene,
  DownloadHierarchyExportFile,
  ExportHierarchyAsPng,
  ExportHierarchyAsSvg,
  ResolveHierarchyExportTheme,
  type HierarchyExportOptions,
  type HierarchyPngExportResult,
  type HierarchySvgExportResult,
};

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

/** Reason describing why the hierarchy viewport changed. */
export type HierarchyViewportChangeReason = 'pan' | 'zoom' | 'fit' | 'programmatic';

/** Construction options for {@link MJHierarchyController}. */
export interface MJHierarchyControllerOptions extends BaseDisplayControllerOptions<HierarchyViewConfigSpec> {
  Slots?: Partial<HierarchySlotHooks>;
  /** Optional explicit host-supplied Department/Division group descriptors (never inferred from labels). */
  Groups?: readonly HierarchyGroupDescriptor[];
  /** Show toolbar Export SVG / Export PNG actions (default `true`). */
  ShowExportActions?: boolean;
  /** Show built-in toolbar (default `true`). */
  ShowToolbar?: boolean;
  /** Show orientation switcher inside toolbar (default `true`). */
  ShowOrientationSwitcher?: boolean;
  /** Optional radial ring step in pixels (default `130`). */
  RadialStepPx?: number;
  /** Optional callback invoked when the user clicks toolbar Export SVG or Export PNG. */
  OnExportAction?: (format: 'svg' | 'png') => void;
  /** Optional callback invoked when toolbar orientation switches. */
  OnOrientationAction?: (previous: HierarchyOrientation, next: HierarchyOrientation) => void;
  /** Optional callback invoked whenever pan, zoom, fit, or programmatic viewport transforms complete. */
  OnViewportChange?: (viewport: DiagramViewport, reason: HierarchyViewportChangeReason) => void;
}

const DEFAULT_NODE_W = 220; // Rich HTML node card width inside <foreignObject>
const DEFAULT_NODE_H = 84; // Rich HTML node card height inside <foreignObject>
const FALLBACK_VIEWPORT_W = 920; // Default viewport width when container has not yet laid out
const FALLBACK_VIEWPORT_H = 540; // Default viewport height when container has not yet laid out
const FIT_PADDING_PX = 48; // Margin around tree bounds when fitting to viewport
const MIN_ZOOM_SCALE = 0.2; // Minimum interactive zoom scale for large org charts
const MAX_ZOOM_SCALE = 2.5; // Maximum interactive zoom scale for close inspection
const MAX_AUTO_FIT_SCALE = 1.05; // Cap auto-fit zoom so small trees never render oversized
const ZOOM_BTN_STEP = 1.25; // Multiplicative step for toolbar ZoomIn / ZoomOut buttons
const WHEEL_ZOOM_SENSITIVITY = 0.0015; // Gentle exponential wheel zoom factor matching diagram-core canvas
const GROUP_CORNER_RADIUS_PX = 10; // Rounded corner radius on Department/Division SVG containers
const GROUP_LABEL_INSET_X_PX = 12; // Left padding for group container header titles
const GROUP_LABEL_BASELINE_Y_PX = 21; // Baseline offset for 12px group header titles inside 32px header

const DEPTH_ACCENT_TOKENS = HIERARCHY_DEPTH_ACCENT_TOKENS;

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

/** Pure L1 vanilla DOM Hierarchy controller backed by `@memberjunction/diagram-core`. */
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
  private groupDescriptors: HierarchyGroupDescriptor[];
  private showExportActions: boolean;
  private showToolbar: boolean;
  private showOrientationSwitcher: boolean;
  private radialStepPx: number | undefined;
  private onExportAction?: (format: 'svg' | 'png') => void;
  private onOrientationAction?: (previous: HierarchyOrientation, next: HierarchyOrientation) => void;
  private onViewportChange?: (viewport: DiagramViewport, reason: HierarchyViewportChangeReason) => void;

  private lastLayout: HierarchyLayoutResult | null = null;
  private draggingNodeId: string | null = null;
  private grabbedNodeId: string | null = null;
  private restoreSearchFocus: boolean = false;
  private detailNodeId: string | null = null;
  private canvasHostEl: HTMLElement | null = null;
  private svgEl: SVGSVGElement | null = null;
  private zoomLayerEl: SVGGElement | null = null;
  private viewport: DiagramViewport = { X: 0, Y: 0, Scale: 1 };
  private hasAppliedInitialFit: boolean = false;
  private panPointerId: number | null = null;
  private panMoved: boolean = false;
  private panStartedOnCard: boolean = false;
  private suppressNextCardClick: boolean = false;
  private panStartClientX: number = 0;
  private panStartClientY: number = 0;
  private panOriginX: number = 0;
  private panOriginY: number = 0;
  private readonly activePointers: Map<number, { ClientX: number; ClientY: number }> = new Map();
  private pinchState: {
    PointerIds: readonly [number, number];
    InitialDistance: number;
    InitialMidpointX: number;
    InitialMidpointY: number;
    InitialViewport: DiagramViewport;
    Moved: boolean;
  } | null = null;

  constructor(options: MJHierarchyControllerOptions = {}) {
    super(DEFAULT_HIERARCHY_CONFIG, options);
    this.hierarchySlots = { ...(options.Slots ?? {}) };
    this.orientation = this.config.orientation ?? 'top-to-bottom';
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    this.focusRecordId = this.config.focusRecordId ?? null;
    this.groupDescriptors = options.Groups ? [...options.Groups] : [];
    this.showExportActions = options.ShowExportActions !== false;
    this.showToolbar = options.ShowToolbar !== false;
    this.showOrientationSwitcher = options.ShowOrientationSwitcher !== false;
    this.radialStepPx = options.RadialStepPx;
    this.onExportAction = options.OnExportAction;
    this.onOrientationAction = options.OnOrientationAction;
    this.onViewportChange = options.OnViewportChange;
    this.MountIfProvided(options.Container);
  }

  public get Orientation(): HierarchyOrientation {
    return this.orientation;
  }

  public set Orientation(value: HierarchyOrientation) {
    if (value === this.orientation) return;
    const prev = this.orientation;
    this.orientation = value;
    this.config = { ...this.config, orientation: value };
    this.hasAppliedInitialFit = false;
    if (this.IsMounted) this.Refresh();
    this.onOrientationAction?.(prev, value);
  }

  public get Groups(): readonly HierarchyGroupDescriptor[] {
    return this.groupDescriptors;
  }

  public set Groups(value: readonly HierarchyGroupDescriptor[]) {
    this.SetGroups(value);
  }

  public get Layout(): HierarchyLayoutResult | null {
    return this.lastLayout;
  }

  /** Current pan/zoom viewport computed via `@memberjunction/diagram-core`. */
  public get Viewport(): DiagramViewport {
    return { ...this.viewport };
  }

  /** Current formatted SVG transform attribute (`translate(x, y) scale(s)`). */
  public get CanvasTransform(): string {
    return FormatDiagramViewportTransform(this.viewport);
  }

  /** Updates explicit host-supplied Department/Division group descriptors without mutating selection or focus. */
  public SetGroups(groups: readonly HierarchyGroupDescriptor[]): void {
    const next = Array.isArray(groups) ? [...groups] : [];
    if (AreHierarchyGroupDescriptorsEqual(this.groupDescriptors, next)) {
      return;
    }
    this.groupDescriptors = next;
    if (this.IsMounted) this.Refresh();
  }

  /** Announces a status or error message through the shared WCAG live-region announcer. */
  public AnnounceStatus(message: string, politeness: 'polite' | 'assertive' = 'polite'): void {
    this.Announce(message, politeness);
  }

  /** Updates toolbar chrome visibility and radial spacing options. */
  public SetChromeOptions(options: {
    ShowExportActions?: boolean;
    ShowToolbar?: boolean;
    ShowOrientationSwitcher?: boolean;
    RadialStepPx?: number;
    OnExportAction?: (format: 'svg' | 'png') => void;
    OnOrientationAction?: (previous: HierarchyOrientation, next: HierarchyOrientation) => void;
    OnViewportChange?: (viewport: DiagramViewport, reason: HierarchyViewportChangeReason) => void;
  }): void {
    if (options.ShowExportActions !== undefined) this.showExportActions = options.ShowExportActions;
    if (options.ShowToolbar !== undefined) this.showToolbar = options.ShowToolbar;
    if (options.ShowOrientationSwitcher !== undefined) this.showOrientationSwitcher = options.ShowOrientationSwitcher;
    if (options.RadialStepPx !== undefined) this.radialStepPx = options.RadialStepPx;
    if (options.OnExportAction !== undefined) this.onExportAction = options.OnExportAction;
    if (options.OnOrientationAction !== undefined) this.onOrientationAction = options.OnOrientationAction;
    if (options.OnViewportChange !== undefined) this.onViewportChange = options.OnViewportChange;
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

  public override GetExportSnapshot(): TabularExportSnapshot {
    const visibleFields = this.GetVisibleFields();
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = this.GetFilteredRecords().filter((rec) => {
      if (!q) return true;
      return visibleFields.some((f) => {
        const val = this.GetAllowedFieldValue(rec, f.Name);
        return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
      });
    });
    return {
      Columns: SchemaFieldsToExportColumns(visibleFields),
      Rows: filtered.map((r) => this.StripDeniedFields(r)),
    };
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
      OnClose: () => {
        untrackOverlay?.();
        untrackOverlay = null;
      },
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
        const moveBtn = CreateHtmlElement(
          doc,
          'button',
          {
            type: 'button',
            class: 'mj-a11y-action-btn',
            'data-mj-move-confirm': nodeId,
          },
          'Move',
        );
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
    this.hasAppliedInitialFit = false;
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

  /** Applies an explicit `DiagramViewport` directly (delegated from host or user gesture). */
  public SetViewport(next: DiagramViewport, emitEvent: boolean = false): void {
    const clampedScale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, next.Scale));
    const normalized: DiagramViewport = { X: next.X, Y: next.Y, Scale: clampedScale };
    this.hasAppliedInitialFit = true;
    this.applyViewport(normalized, emitEvent, 'programmatic');
  }

  /** Sets the zoom scale around the canvas center via `@memberjunction/diagram-core`. */
  public SetZoomLevel(scale: number, emitEvent: boolean = true): DiagramViewport {
    const { Width, Height } = this.getViewportSize();
    const next = ZoomHierarchyViewportAtPoint(
      this.viewport,
      scale,
      { X: Width / 2, Y: Height / 2 },
      MIN_ZOOM_SCALE,
      MAX_ZOOM_SCALE,
    );
    this.hasAppliedInitialFit = true;
    this.applyViewport(next, emitEvent, 'zoom');
    return { ...this.viewport };
  }

  /** Centers the viewport on a specific positioned hierarchy node. */
  public CenterOnNode(nodeId: string): boolean {
    const node = this.lastLayout?.Nodes.find((n) => IdsEqual(n.ID, nodeId));
    if (!node) return false;
    const { Width, Height } = this.getViewportSize();
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;
    const next = CenterHierarchyViewportOnNode(node, nodeW, nodeH, Width, Height, this.viewport.Scale);
    this.hasAppliedInitialFit = true;
    this.applyViewport(next, false, 'programmatic');
    return true;
  }

  /** Fits all visible nodes and Department/Division groups into the viewport via `@memberjunction/diagram-core`. */
  public FitViewport(emitEvent: boolean = true, preserveScale?: number): DiagramViewport | null {
    if (!this.lastLayout || this.lastLayout.Nodes.length === 0) return null;
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;
    const { Width, Height } = this.getViewportSize();
    const fitted = ComputeHierarchyFitViewport(this.lastLayout, Width, Height, {
      NodeWidth: nodeW,
      NodeHeight: nodeH,
      Padding: FIT_PADDING_PX,
      MinScale: MIN_ZOOM_SCALE,
      MaxScale: MAX_AUTO_FIT_SCALE,
      PreserveScale: preserveScale,
    });
    if (!fitted) return null;
    this.hasAppliedInitialFit = true;
    this.applyViewport(fitted, emitEvent, 'fit');
    return { ...this.viewport };
  }

  /** Exports the active hierarchy scene as standalone stylesheet-free SVG via `@memberjunction/diagram-core`. */
  public ExportSvg(options?: HierarchyExportOptions): HierarchySvgExportResult | null {
    if (!this.lastLayout) return null;
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;
    return ExportHierarchyAsSvg(this.lastLayout, {
      Title: this.ariaLabel,
      NodeWidth: nodeW,
      NodeHeight: nodeH,
      RootElement: this.rootElement,
      ...options,
    });
  }

  /** Exports the active hierarchy scene as a browser Canvas 2D PNG via `@memberjunction/diagram-core/dom`. */
  public async ExportPng(
    options?: HierarchyExportOptions & DiagramPngExportOptions,
  ): Promise<HierarchyPngExportResult | null> {
    if (!this.lastLayout) return null;
    const nodeW = this.config.nodeWidth ?? DEFAULT_NODE_W;
    const nodeH = this.config.nodeHeight ?? DEFAULT_NODE_H;
    return ExportHierarchyAsPng(this.lastLayout, {
      Title: this.ariaLabel,
      NodeWidth: nodeW,
      NodeHeight: nodeH,
      RootElement: this.rootElement,
      ...options,
    });
  }

  /**
   * Exports and downloads the active hierarchy as a named SVG or PNG file via the
   * shared L1 download helper, announcing failures assertively instead of swallowing them.
   */
  public async DownloadExport(format: 'svg' | 'png', fileName?: string): Promise<boolean> {
    if (this.destroyed || !this.lastLayout) {
      this.Announce(`${format.toUpperCase()} export failed: no hierarchy layout is available.`, 'assertive');
      return false;
    }
    const targetName = fileName ?? BuildHierarchyExportFileName(this.ariaLabel, format);
    const doc = this.rootElement?.ownerDocument;
    if (format === 'svg') {
      const before = new BeforeExportEventArgs(this, 'svg');
      if (!this.EmitBefore('BeforeExport', before)) return false;
      try {
        const exported = this.ExportSvg();
        const svg = exported?.Svg ?? '';
        if (!svg) {
          this.Announce('SVG export failed: empty SVG output.', 'assertive');
          return false;
        }
        this.EmitAfter('AfterExport', new AfterExportEventArgs(this, 'svg', svg.length));
        const downloaded = DownloadHierarchyExportFile(svg, 'image/svg+xml;charset=utf-8', targetName, doc);
        if (!downloaded) {
          this.Announce('SVG export failed: browser download API is unavailable.', 'assertive');
          return false;
        }
        this.Announce(`Downloaded ${targetName} (${this.lastLayout.Nodes.length} hierarchy nodes).`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.Announce(`SVG export failed: ${msg}`, 'assertive');
        return false;
      }
    }

    try {
      const png = await this.ExportPng();
      if (!png || png.Bytes.byteLength === 0) {
        this.Announce('PNG export failed: empty PNG output.', 'assertive');
        return false;
      }
      const downloaded = DownloadHierarchyExportFile(png.Blob, png.MimeType, targetName, doc);
      if (!downloaded) {
        this.Announce('PNG export failed: browser download API is unavailable.', 'assertive');
        return false;
      }
      this.Announce(`Downloaded ${targetName} (${png.Width}×${png.Height}).`);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.Announce(`PNG export failed: ${msg}`, 'assertive');
      return false;
    }
  }

  public override Export(format: DisplayExportFormat): string {
    if (format !== 'svg' || !this.lastLayout) {
      return super.Export(format);
    }
    if (this.destroyed) return '';
    const before = new BeforeExportEventArgs(this, 'svg');
    if (!this.EmitBefore('BeforeExport', before)) return '';
    const exported = this.ExportSvg();
    const output = exported?.Svg ?? '';
    this.EmitAfter('AfterExport', new AfterExportEventArgs(this, 'svg', output.length));
    this.Announce(`Exported ${this.lastLayout.Nodes.length} hierarchy nodes as SVG.`);
    return output;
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
    this.FitViewport(true);
    this.restoreSearchInputFocusIfRequested();
  }

  public override ZoomIn(): void {
    this.SetZoomLevel(this.viewport.Scale * ZOOM_BTN_STEP, true);
  }

  public override ZoomOut(): void {
    this.SetZoomLevel(this.viewport.Scale / ZOOM_BTN_STEP, true);
  }

  public override ResetViewport(): void {
    this.FitViewport(true);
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
    const nextOrientation = this.config.orientation ?? 'top-to-bottom';
    if (nextOrientation !== this.orientation) {
      this.hasAppliedInitialFit = false;
    }
    this.orientation = nextOrientation;
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    const nextFocus = this.config.focusRecordId ?? null;
    if (nextFocus !== this.focusRecordId) {
      this.hasAppliedInitialFit = false;
    }
    this.focusRecordId = nextFocus;
  }

  protected override OnStateApply(state: Partial<HierarchyControllerState>): void {
    if (state.orientation) this.orientation = state.orientation;
    if (state.collapsedNodeIds) this.collapsedNodeIds = new Set(state.collapsedNodeIds);
    if (state.focusRecordId !== undefined) this.focusRecordId = state.focusRecordId;
    if (state.searchQuery !== undefined) this.searchQuery = state.searchQuery;
  }

  protected override CleanupBeforeRender(): void {
    this.panPointerId = null;
    this.panMoved = false;
    this.svgEl = null;
    this.zoomLayerEl = null;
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
      RadialStepPx: this.radialStepPx,
      Groups: this.groupDescriptors,
    });
    this.lastLayout = layout;

    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-hc-wrapper',
      'data-mj-hierarchy': 'true',
      'data-orientation': this.orientation,
    });

    if (this.showToolbar) {
      wrap.appendChild(this.renderToolbar(doc, layout));
    }

    const canvasHost = CreateHtmlElement(doc, 'div', { class: 'mj-hc-canvas-container' });
    this.canvasHostEl = canvasHost;

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-hc-svg',
      role: 'group',
      'aria-label': `${this.ariaLabel} (${layout.Nodes.length} nodes)`,
    });
    svg.style.touchAction = 'none';
    this.svgEl = svg;

    const zoomLayer = CreateSvgElement(doc, 'g', { class: 'mj-hc-zoom-layer' });
    this.zoomLayerEl = zoomLayer;
    svg.appendChild(zoomLayer);

    if (layout.Groups.length > 0) {
      zoomLayer.appendChild(this.renderGroupsLayer(doc, layout.Groups));
    }

    zoomLayer.appendChild(this.renderLinksLayer(doc, layout, nodeW, nodeH));

    if (layout.Groups.length > 0) {
      zoomLayer.appendChild(this.renderGroupLabelsLayer(doc, layout.Groups));
    }

    const { nodesGroupEl, nodeEls } = this.renderNodesLayer(doc, layout, nodeW, nodeH);
    zoomLayer.appendChild(nodesGroupEl);

    this.attachViewportInteractions(svg);
    SetRovingTabIndex(nodeEls, 0);
    canvasHost.appendChild(svg);

    const detailNode = this.detailNodeId ? layout.Nodes.find((n) => IdsEqual(n.ID, this.detailNodeId)) ?? null : null;
    canvasHost.appendChild(this.renderDetailDrawer(doc, detailNode));

    wrap.appendChild(canvasHost);
    wrap.appendChild(this.buildAccessibleTable(doc, layout));
    content.appendChild(wrap);

    if (!this.hasAppliedInitialFit) {
      this.FitViewport(false);
    } else {
      this.applyViewportTransformToDom();
    }
    this.restoreSearchInputFocusIfRequested();
  }

  private renderGroupsLayer(doc: Document, groups: readonly PositionedHierarchyGroup[]): SVGGElement {
    const layer = CreateSvgElement(doc, 'g', {
      class: 'mj-hc-groups',
      'aria-hidden': 'true',
    });

    for (const group of groups) {
      const container = CreateSvgElement(doc, 'g', {
        class: `mj-hc-group mj-hc-group--${group.Kind}`,
        'data-group-id': group.ID,
        'data-group-kind': group.Kind,
      });

      const body = CreateSvgElement(doc, 'rect', {
        class: 'mj-hc-group-box',
        x: String(group.X),
        y: String(group.Y),
        width: String(group.Width),
        height: String(group.Height),
        rx: String(GROUP_CORNER_RADIUS_PX),
        ry: String(GROUP_CORNER_RADIUS_PX),
      });
      body.style.fill = `color-mix(in srgb, ${group.AccentColor} 8%, var(--mj-bg-surface))`;
      body.style.stroke = `color-mix(in srgb, ${group.AccentColor} 38%, var(--mj-border-default))`;
      body.style.strokeWidth = '1.25';
      container.appendChild(body);

      const headerStrip = CreateSvgElement(doc, 'rect', {
        class: 'mj-hc-group-header',
        x: String(group.X),
        y: String(group.Y),
        width: String(group.Width),
        height: String(group.HeaderHeight),
        rx: String(GROUP_CORNER_RADIUS_PX),
        ry: String(GROUP_CORNER_RADIUS_PX),
      });
      headerStrip.style.fill = `color-mix(in srgb, ${group.AccentColor} 14%, var(--mj-bg-surface))`;
      container.appendChild(headerStrip);

      layer.appendChild(container);
    }

    return layer;
  }

  private renderGroupLabelsLayer(doc: Document, groups: readonly PositionedHierarchyGroup[]): SVGGElement {
    const layer = CreateSvgElement(doc, 'g', {
      class: 'mj-hc-group-labels',
      'aria-hidden': 'true',
    });

    for (const group of groups) {
      const labelText = group.Subtitle ? `${group.Label} · ${group.Subtitle}` : group.Label;
      if (!labelText) continue;
      const approxWidth = Math.min(
        Math.max(48, labelText.length * 7.2 + 16),
        Math.max(48, group.Width - 16),
      );
      const backing = CreateSvgElement(doc, 'rect', {
        class: 'mj-hc-group-label-bg',
        'data-group-id': group.ID,
        x: String(Number((group.X + 8).toFixed(1))),
        y: String(Number((group.Y + 6).toFixed(1))),
        width: String(Number(approxWidth.toFixed(1))),
        height: '20',
        rx: '4',
        ry: '4',
      });
      backing.style.fill = 'var(--mj-bg-surface)';
      backing.style.fillOpacity = '0.94';
      layer.appendChild(backing);

      const title = CreateSvgElement(doc, 'text', {
        class: 'mj-hc-group-label',
        'data-group-id': group.ID,
        x: String(Number((group.X + GROUP_LABEL_INSET_X_PX).toFixed(1))),
        y: String(Number((group.Y + GROUP_LABEL_BASELINE_Y_PX).toFixed(1))),
      });
      title.style.fill = 'var(--mj-text-primary)';
      title.style.fontSize = '12px';
      title.style.fontWeight = '600';
      title.textContent = labelText;
      layer.appendChild(title);
    }

    return layer;
  }

  private renderLinksLayer(
    doc: Document,
    layout: HierarchyLayoutResult,
    nodeW: number,
    nodeH: number,
  ): SVGGElement {
    const matchedNodeSet = new Set(layout.Nodes.filter((n) => n.IsOnMatchPath || n.IsMatched).map((n) => n.ID));
    const linksGroup = CreateSvgElement(doc, 'g', { class: 'mj-hc-links' });
    const routingMode = this.orientation === 'radial' ? 'straight' : 'orthogonal';

    for (const link of layout.Links) {
      const isHighlight = matchedNodeSet.has(link.ParentID) && matchedNodeSet.has(link.ChildID);
      const pathD = this.resolveLinkPath(link, nodeW, nodeH);
      const path = CreateSvgElement(doc, 'path', {
        class: `mj-hc-link${isHighlight ? ' mj-hc-link--highlight' : ''}`,
        d: pathD,
        'data-link-key': `${link.ParentID}->${link.ChildID}`,
        'data-routing': routingMode,
      });
      linksGroup.appendChild(path);
    }

    return linksGroup;
  }

  private renderNodesLayer(
    doc: Document,
    layout: HierarchyLayoutResult,
    nodeW: number,
    nodeH: number,
  ): { nodesGroupEl: SVGGElement; nodeEls: HTMLElement[] } {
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

      this.wireNodeInteractions(card, node, layout.Nodes, nodeEls, idx);
      nodeEls.push(card);
      fo.appendChild(card);
      nodesGroupEl.appendChild(fo);
    });

    return { nodesGroupEl, nodeEls };
  }

  private wireNodeInteractions(
    card: HTMLElement,
    node: PositionedHierarchyNode,
    allNodes: readonly PositionedHierarchyNode[],
    nodeEls: HTMLElement[],
    idx: number,
  ): void {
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
      if (this.suppressNextCardClick) {
        this.suppressNextCardClick = false;
        return;
      }
      this.SelectNode(node.ID);
    });
    this.Listen(card, 'dblclick', (ev) => {
      ev.stopPropagation();
      this.OpenDetailPanel(node.ID);
    });
    this.Listen(card, 'keydown', (ev) => this.handleNodeKeydown(ev as KeyboardEvent, node, allNodes, nodeEls, idx));
  }

  private attachViewportInteractions(svg: SVGSVGElement): void {
    const CARD_PAN_THRESHOLD_PX = 5; // Movement threshold before a card-origin drag becomes a pan
    this.activePointers.clear();
    this.pinchState = null;
    this.panPointerId = null;
    this.panMoved = false;
    this.panStartedOnCard = false;
    this.suppressNextCardClick = false;
    const capturedPointers = new Set<number>();

    const capturePointer = (pointerId: number): void => {
      if (capturedPointers.has(pointerId)) return;
      try {
        svg.setPointerCapture?.(pointerId);
        capturedPointers.add(pointerId);
      } catch {
        // Ignore in jsdom or synthetic pointer events
      }
    };

    const releasePointer = (pointerId: number): void => {
      if (!capturedPointers.has(pointerId)) return;
      capturedPointers.delete(pointerId);
      try {
        svg.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore in jsdom
      }
    };

    const getMidpointInSvg = (
      p1: { ClientX: number; ClientY: number },
      p2: { ClientX: number; ClientY: number },
    ): { X: number; Y: number; Distance: number } => {
      const rect = svg.getBoundingClientRect?.();
      const left = rect ? rect.left : 0;
      const top = rect ? rect.top : 0;
      const mx = (p1.ClientX + p2.ClientX) / 2 - left;
      const my = (p1.ClientY + p2.ClientY) / 2 - top;
      const dist = Math.hypot(p2.ClientX - p1.ClientX, p2.ClientY - p1.ClientY);
      return { X: mx, Y: my, Distance: dist };
    };

    const startPinchFromActive = (): void => {
      const entries = Array.from(this.activePointers.entries());
      if (entries.length < 2) return;
      const [id1, p1] = entries[0]!;
      const [id2, p2] = entries[1]!;
      capturePointer(id1);
      capturePointer(id2);
      const geom = getMidpointInSvg(p1, p2);
      this.panPointerId = null;
      this.panMoved = false;
      this.panStartedOnCard = false;
      this.pinchState = {
        PointerIds: [id1, id2],
        InitialDistance: Math.max(1, geom.Distance),
        InitialMidpointX: geom.X,
        InitialMidpointY: geom.Y,
        InitialViewport: { ...this.viewport },
        Moved: false,
      };
    };

    this.Listen(svg, 'pointerdown', (ev) => {
      const pe = ev as PointerEvent;
      if (pe.pointerType === 'mouse' && pe.button !== 0) return;
      const target = pe.target as Element | null;
      if (target?.closest('button, input, select, a')) return;
      const onCard = Boolean(target?.closest('.mj-node-card'));
      if (onCard && pe.pointerType !== 'touch' && this.config.allowDragDropReparent) {
        return;
      }

      if (this.activePointers.size >= 2 && !this.activePointers.has(pe.pointerId)) {
        return;
      }

      this.activePointers.set(pe.pointerId, { ClientX: pe.clientX, ClientY: pe.clientY });
      // For card-origin presses, defer setPointerCapture until movement exceeds CARD_PAN_THRESHOLD_PX
      // so normal clicks and double-clicks still target the card in Chromium (C4-1).
      if (!onCard) {
        capturePointer(pe.pointerId);
      }

      if (this.activePointers.size === 1) {
        this.pinchState = null;
        this.panPointerId = pe.pointerId;
        this.panMoved = false;
        this.panStartedOnCard = onCard;
        this.suppressNextCardClick = false;
        this.panStartClientX = pe.clientX;
        this.panStartClientY = pe.clientY;
        this.panOriginX = this.viewport.X;
        this.panOriginY = this.viewport.Y;
      } else if (this.activePointers.size === 2) {
        startPinchFromActive();
      }
    });

    const handlePointerMove = (ev: Event): void => {
      const pe = ev as PointerEvent;
      if (!this.activePointers.has(pe.pointerId)) return;
      this.activePointers.set(pe.pointerId, { ClientX: pe.clientX, ClientY: pe.clientY });

      if (this.pinchState) {
        const [id1, id2] = this.pinchState.PointerIds;
        const p1 = this.activePointers.get(id1);
        const p2 = this.activePointers.get(id2);
        if (!p1 || !p2) return;
        const geom = getMidpointInSvg(p1, p2);
        const ratio = geom.Distance / this.pinchState.InitialDistance;
        const targetScale =
          this.pinchState.InitialViewport.Scale * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
        const panDx = geom.X - this.pinchState.InitialMidpointX;
        const panDy = geom.Y - this.pinchState.InitialMidpointY;
        const shiftedBase: DiagramViewport = {
          X: this.pinchState.InitialViewport.X + panDx,
          Y: this.pinchState.InitialViewport.Y + panDy,
          Scale: this.pinchState.InitialViewport.Scale,
        };
        const next = ZoomHierarchyViewportAtPoint(
          shiftedBase,
          targetScale,
          { X: geom.X, Y: geom.Y },
          MIN_ZOOM_SCALE,
          MAX_ZOOM_SCALE,
        );
        this.pinchState.Moved = true;
        this.viewport = next;
        this.hasAppliedInitialFit = true;
        this.applyViewportTransformToDom();
        return;
      }

      if (this.panPointerId === null || pe.pointerId !== this.panPointerId) return;
      const dx = pe.clientX - this.panStartClientX;
      const dy = pe.clientY - this.panStartClientY;
      if (this.panStartedOnCard && !this.panMoved) {
        if (Math.hypot(dx, dy) < CARD_PAN_THRESHOLD_PX) {
          return;
        }
        capturePointer(pe.pointerId);
        this.suppressNextCardClick = true;
      }
      if (dx !== 0 || dy !== 0) {
        this.panMoved = true;
      }
      this.viewport = {
        X: this.panOriginX + dx,
        Y: this.panOriginY + dy,
        Scale: this.viewport.Scale,
      };
      this.hasAppliedInitialFit = true;
      this.applyViewportTransformToDom();
    };
    this.Listen(svg, 'pointermove', handlePointerMove);

    const endPointer = (ev: Event): void => {
      const pe = ev as PointerEvent;
      if (!this.activePointers.has(pe.pointerId)) return;
      this.activePointers.delete(pe.pointerId);
      releasePointer(pe.pointerId);

      if (this.pinchState) {
        const wasPinchMoved = this.pinchState.Moved;
        this.pinchState = null;
        if (this.activePointers.size === 1) {
          const [remainingId, remainingPt] = Array.from(this.activePointers.entries())[0]!;
          this.panPointerId = remainingId;
          this.panMoved = false;
          this.panStartedOnCard = false;
          this.panStartClientX = remainingPt.ClientX;
          this.panStartClientY = remainingPt.ClientY;
          this.panOriginX = this.viewport.X;
          this.panOriginY = this.viewport.Y;
        }
        if (wasPinchMoved) {
          this.onViewportChange?.(this.Viewport, 'zoom');
        }
        return;
      }

      if (this.panPointerId === null || pe.pointerId !== this.panPointerId) return;
      const didMove = this.panMoved;
      const wasOnCard = this.panStartedOnCard;
      this.panPointerId = null;
      this.panMoved = false;
      this.panStartedOnCard = false;
      if (didMove && wasOnCard) {
        // Clear suppression on next macrotask if the trailing click lands on <svg> or never fires (C4-1)
        const win = svg.ownerDocument?.defaultView;
        if (win && typeof win.setTimeout === 'function') {
          win.setTimeout(() => {
            this.suppressNextCardClick = false;
          }, 0);
        }
      }
      if (didMove) {
        this.onViewportChange?.(this.Viewport, 'pan');
      }
    };
    this.Listen(svg, 'pointerup', endPointer);
    this.Listen(svg, 'pointercancel', endPointer);
    this.Listen(svg, 'click', () => {
      if (this.suppressNextCardClick) {
        this.suppressNextCardClick = false;
      }
    });

    this.Listen(
      svg,
      'wheel',
      (ev) => {
        const we = ev as WheelEvent;
        if (!Number.isFinite(we.deltaY) || we.deltaY === 0) return;
        we.preventDefault();
        const rect = svg.getBoundingClientRect?.();
        const anchorX = rect ? we.clientX - rect.left : this.getViewportSize().Width / 2;
        const anchorY = rect ? we.clientY - rect.top : this.getViewportSize().Height / 2;
        const factor = Math.exp(-we.deltaY * WHEEL_ZOOM_SENSITIVITY);
        const next = ZoomHierarchyViewportAtPoint(
          this.viewport,
          this.viewport.Scale * factor,
          { X: anchorX, Y: anchorY },
          MIN_ZOOM_SCALE,
          MAX_ZOOM_SCALE,
        );
        this.hasAppliedInitialFit = true;
        this.applyViewport(next, true, 'zoom');
      },
      { passive: false },
    );
  }

  private buildAccessibleTable(doc: Document, layout: HierarchyLayoutResult): HTMLElement {
    const groupLabelByNodeKey = new Map<string, string>();
    for (const g of layout.Groups) {
      for (const memberId of g.MemberNodeIds) {
        const key = NormalizeIdKey(memberId);
        const prev = groupLabelByNodeKey.get(key);
        groupLabelByNodeKey.set(key, prev ? `${prev} / ${g.Label}` : g.Label);
      }
    }

    if (layout.Groups.length > 0) {
      return BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} hierarchy nodes`,
        ['ID', 'Name', 'Parent', 'Group', 'Depth'],
        layout.Nodes.map((n) => [
          n.ID,
          n.Name,
          n.ParentKey ?? '(Root)',
          groupLabelByNodeKey.get(NormalizeIdKey(n.ID)) ?? '—',
          String(n.Depth),
        ]),
      );
    }

    return BuildAccessibleDataTable(
      doc,
      `${this.ariaLabel} hierarchy nodes`,
      ['ID', 'Name', 'Parent', 'Depth'],
      layout.Nodes.map((n) => [n.ID, n.Name, n.ParentKey ?? '(Root)', String(n.Depth)]),
    );
  }

  private renderToolbar(doc: Document, layout: HierarchyLayoutResult): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-hc-toolbar',
      role: 'toolbar',
      'aria-label': 'Hierarchy controls',
    });

    if (this.config.showSearch !== false) {
      this.appendSearchControls(doc, toolbar, layout);
    }

    if (this.focusRecordId) {
      this.appendFocusPill(doc, toolbar, layout);
    }

    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-hc-actions' });
    if (this.showOrientationSwitcher) {
      this.appendOrientationSwitcher(doc, actions);
      actions.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-hc-divider', 'aria-hidden': 'true' }));
    }
    this.appendExpandCollapseControls(doc, actions);
    actions.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-hc-divider', 'aria-hidden': 'true' }));
    this.appendZoomControls(doc, actions);

    if (this.showExportActions) {
      actions.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-hc-divider', 'aria-hidden': 'true' }));
      this.appendExportControls(doc, actions);
    }

    toolbar.appendChild(actions);
    return toolbar;
  }

  private appendSearchControls(doc: Document, toolbar: HTMLElement, layout: HierarchyLayoutResult): void {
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
      this.SetSearchQuery(input.value, true);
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

  private appendFocusPill(doc: Document, toolbar: HTMLElement, layout: HierarchyLayoutResult): void {
    const focusedNode = layout.Nodes.find((n) => IdsEqual(n.ID, this.focusRecordId));
    const pill = CreateHtmlElement(doc, 'div', { class: 'mj-hc-focus-pill' });
    pill.appendChild(CreateHtmlElement(doc, 'span', undefined, `Subtree: ${focusedNode?.Name ?? this.focusRecordId}`));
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

  private appendOrientationSwitcher(doc: Document, actions: HTMLElement): void {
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
  }

  private appendExpandCollapseControls(doc: Document, actions: HTMLElement): void {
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
  }

  private appendZoomControls(doc: Document, actions: HTMLElement): void {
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
  }

  private appendExportControls(doc: Document, actions: HTMLElement): void {
    const exportButtons: ReadonlyArray<{ Format: 'svg' | 'png'; Icon: string; Aria: string; Title: string }> = [
      { Format: 'svg', Icon: 'fa-solid fa-file-code', Aria: 'Export hierarchy as SVG', Title: 'Export SVG' },
      { Format: 'png', Icon: 'fa-solid fa-image', Aria: 'Export hierarchy as PNG', Title: 'Export PNG' },
    ];
    for (const eb of exportButtons) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-hc-tool-btn',
        'data-mj-export': eb.Format,
        'aria-label': eb.Aria,
        title: eb.Title,
      });
      btn.appendChild(CreateHtmlElement(doc, 'i', { class: eb.Icon, 'aria-hidden': 'true' }));
      this.Listen(btn, 'click', () => {
        if (this.onExportAction) {
          this.onExportAction(eb.Format);
        } else {
          void this.DownloadExport(eb.Format);
        }
      });
      actions.appendChild(btn);
    }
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
      const moveBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: 'mj-node-action-btn',
          tabindex: '-1',
          'aria-label': `Move ${node.Name} to another parent`,
          'data-mj-move-to-btn': node.ID,
          title: 'Move to...',
        },
        'Move',
      );
      moveBtn.style.width = 'auto';
      moveBtn.style.padding = '0 5px';
      moveBtn.style.whiteSpace = 'nowrap';
      moveBtn.style.fontSize = '10px';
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
      const statCard = CreateHtmlElement(doc, 'div', { class: 'mj-stat-card' });
      statCard.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-stat-num' }, s.Num));
      statCard.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-stat-label' }, s.Label));
      stats.appendChild(statCard);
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

  private resolveLinkPath(link: PositionedHierarchyLink, nodeW: number, nodeH: number): string {
    if (link.PathD && link.PathD.length > 0) {
      return link.PathD;
    }
    if (this.orientation === 'radial') {
      return BuildRadialHierarchyLinkPath(link, nodeW, nodeH);
    }
    if (this.orientation === 'left-to-right') {
      const sx = link.X1 + nodeW;
      const sy = link.Y1 + nodeH / 2;
      const tx = link.X2;
      const ty = link.Y2 + nodeH / 2;
      const mx = (sx + tx) / 2;
      return `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${mx.toFixed(1)} ${sy.toFixed(1)} L ${mx.toFixed(1)} ${ty.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    }
    const sx = link.X1 + nodeW / 2;
    const sy = link.Y1 + nodeH;
    const tx = link.X2 + nodeW / 2;
    const ty = link.Y2;
    const my = (sy + ty) / 2;
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${sx.toFixed(1)} ${my.toFixed(1)} L ${tx.toFixed(1)} ${my.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
  }

  private applyViewport(
    next: DiagramViewport,
    emitEvent: boolean,
    reason: HierarchyViewportChangeReason = 'programmatic',
  ): void {
    const previousScale = this.viewport.Scale;
    if (emitEvent) {
      const before = new BeforeViewportChangeEventArgs(this, previousScale, next.Scale);
      if (!this.EmitBefore('BeforeViewportChange', before)) return;
    }
    this.viewport = { X: next.X, Y: next.Y, Scale: next.Scale };
    this.zoom = next.Scale;
    this.applyViewportTransformToDom();
    this.onViewportChange?.(this.Viewport, reason);
    if (emitEvent) {
      this.EmitAfter('AfterViewportChange', new AfterViewportChangeEventArgs(this, next.Scale));
    }
  }

  private applyViewportTransformToDom(): void {
    const transform = FormatDiagramViewportTransform(this.viewport);
    if (this.zoomLayerEl) {
      this.zoomLayerEl.setAttribute('transform', transform);
    }
    if (this.rootElement) {
      this.rootElement.style.setProperty('--mj-display-active-zoom', String(this.viewport.Scale));
    }
  }

  private restoreSearchInputFocusIfRequested(): void {
    if (!this.restoreSearchFocus) return;
    this.restoreSearchFocus = false;
    const searchEl = this.contentElement?.querySelector<HTMLInputElement>('.mj-hc-search-input');
    if (searchEl) {
      searchEl.focus();
      const len = searchEl.value.length;
      try {
        searchEl.setSelectionRange(len, len);
      } catch {
        // Ignore selection range errors on search inputs
      }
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
