import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { CompositeKey, EntityInfo, KeyValuePair, RunView } from '@memberjunction/core';
import {
  AreHierarchyGroupDescriptorsEqual,
  type HierarchyGroupDescriptor,
} from '@memberjunction/display-core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { FormNavigationEvent, RecordNavigationEvent } from '@memberjunction/ng-base-forms';
import {
  AfterFocusChangeEventArgs,
  AfterHierarchyNodeCollapseEventArgs,
  AfterHierarchyNodeExpandEventArgs,
  AfterNodeReparentEventArgs,
  BeforeHierarchyNodeCollapseEventArgs,
  BeforeHierarchyNodeExpandEventArgs,
  BeforeNodeReparentEventArgs,
  HierarchyCanvasComponent,
  HierarchyNodeActionEventArgs,
  HierarchyNodeInteractionEventArgs,
  HierarchyOrientationChangeEventArgs,
  type HierarchyCanvasNode,
  type HierarchyCanvasPngExportResult,
} from '@memberjunction/ng-hierarchy-canvas';
import {
  HierarchyNodeData,
  HierarchyTreeConfig,
  HierarchyTreeOrientation,
} from '../models/hierarchy-tree.types';
import {
  CancelableHierarchyNodeEvent,
  CancelableReparentEvent,
  HierarchyNodeEvent,
  NodeActionEvent,
  ReparentEvent,
} from '../events/hierarchy-tree.events';

const ZOOM_PERSIST_EPSILON = 0.0051; // Absorbs 2-decimal toFixed(2) persistence rounding without stalling fine wheel zoom

/**
 * Thin L2A MemberJunction wrapper over pure L1A `<mj-hierarchy-canvas>` (`@memberjunction/ng-hierarchy-canvas`).
 *
 * Keeps ONLY MemberJunction-aware concerns:
 * - `EntityInfo` lookup & self-referencing FK / NameField auto-resolution via `ProviderToUse`
 * - `RunView.FromMetadataProvider(this.ProviderToUse)` loading with stale-response generation guard
 * - `CompositeKey` extraction & `RecordNavigationEvent` / `FormNavigationEvent` routing intent
 * - Entity record attribute formatting for the detail drawer slot
 *
 * All layout (top-down, left-to-right, radial), search & ancestor expansion, subtree focus,
 * drag/keyboard reparenting, zoom/pan, and WCAG 2.1 AA accessibility delegate to `<mj-hierarchy-canvas>`.
 */
@Component({
  selector: 'mj-hierarchy-tree',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-hierarchy-tree' },
  standalone: true,
  imports: [CommonModule, HierarchyCanvasComponent],
  templateUrl: './hierarchy-tree.component.html',
  styleUrls: ['./hierarchy-tree.component.css'],
})
export class HierarchyTreeComponent extends BaseAngularComponent implements OnInit, AfterViewInit, OnChanges, OnDestroy {
  constructor(private readonly cdr?: ChangeDetectorRef) {
    super();
  }

  @ViewChild('canvas', { static: false })
  public Canvas?: HierarchyCanvasComponent;

  @Input() Config!: HierarchyTreeConfig;
  @Input() Data?: Record<string, unknown>[];
  @Input() ActiveRecordID?: string;
  @Input() FocusRecordID?: string;
  @Input() AllowNodeActions: boolean = true;
  @Input() ZoomLevel?: number;

  private groups: HierarchyGroupDescriptor[] = [];

  /** Optional explicit Department/Division group descriptors forwarded to `<mj-hierarchy-canvas>`. */
  @Input()
  public get Groups(): HierarchyGroupDescriptor[] {
    return this.groups;
  }
  public set Groups(value: HierarchyGroupDescriptor[] | undefined) {
    const next = Array.isArray(value) ? [...value] : [];
    if (AreHierarchyGroupDescriptorsEqual(this.groups, next)) {
      return;
    }
    this.groups = next;
    if (this.Canvas) {
      this.Canvas.Groups = this.groups;
    }
  }

  @Output() NodeClick = new EventEmitter<HierarchyNodeEvent>();
  @Output() NodeDoubleClick = new EventEmitter<HierarchyNodeEvent>();
  @Output() NodeSelect = new EventEmitter<HierarchyNodeEvent>();
  @Output() BeforeNodeExpand = new EventEmitter<CancelableHierarchyNodeEvent>();
  @Output() AfterNodeExpand = new EventEmitter<HierarchyNodeEvent>();
  @Output() BeforeNodeCollapse = new EventEmitter<CancelableHierarchyNodeEvent>();
  @Output() AfterNodeCollapse = new EventEmitter<HierarchyNodeEvent>();
  @Output() BeforeReparent = new EventEmitter<CancelableReparentEvent>();
  @Output() AfterReparent = new EventEmitter<ReparentEvent>();
  @Output() BeforeNodeReparent = new EventEmitter<BeforeNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>>();
  @Output() AfterNodeReparent = new EventEmitter<AfterNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>>();
  @Output() NodeAction = new EventEmitter<NodeActionEvent>();
  @Output() OrientationChange = new EventEmitter<HierarchyTreeOrientation>();
  @Output() ZoomChange = new EventEmitter<number>();
  @Output() Navigate = new EventEmitter<FormNavigationEvent>();

  // ---- Public State ----
  public Loading: boolean = false;
  public ErrorMessage: string | null = null;
  public AllNodes: HierarchyNodeData[] = [];
  public RootNodes: HierarchyNodeData[] = [];
  public CanvasNodes: HierarchyCanvasNode[] = [];
  public SelectedNode: HierarchyNodeData | null = null;
  public FocusedNode: HierarchyNodeData | null = null;

  private nodeMap = new Map<string, HierarchyNodeData>();
  /** Set once a parent walk has been cut at a cycle, so a build warns only once. */
  private ancestorCycleWarned = false;
  private entityInfo: EntityInfo | null = null;
  private isDestroyed: boolean = false;
  private loadGeneration: number = 0;
  private previousConfigState: Partial<HierarchyTreeConfig> = {};

  public get EffectiveActiveRecordID(): string | null {
    return this.ActiveRecordID ?? this.Config?.ActiveRecordID ?? null;
  }

  public get EffectiveFocusRecordID(): string | null {
    return this.FocusRecordID ?? this.Config?.FocusRecordID ?? null;
  }

  public ngOnInit(): void {
    this.initializeConfig();
    if (this.Config) {
      this.previousConfigState = {
        EntityName: this.Config.EntityName,
        ExtraFilter: this.Config.ExtraFilter,
        OrderBy: this.Config.OrderBy,
        MaxRows: this.Config.MaxRows,
        ParentField: this.Config.ParentField,
      };
    }
    this.LoadData();
  }

  public ngAfterViewInit(): void {
    if (this.Canvas && this.groups.length > 0) {
      this.Canvas.Groups = this.groups;
    }
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (this.isDestroyed) return;
    const configChanged = Boolean(changes['Config'] && !changes['Config'].isFirstChange());
    if (configChanged) this.initializeConfig();
    const sourceChanged = configChanged && this.hasDataConfigChanged(this.Config);

    if (changes['Data'] && !changes['Data'].isFirstChange()) {
      this.loadGeneration++;
      this.Loading = false;
      this.ErrorMessage = null;
      if (sourceChanged) this.resolveEntityInfo();
      this.BuildTreeFromData(this.Data ?? []);
    } else if (configChanged && sourceChanged) {
      this.LoadData();
    } else if (changes['FocusRecordID'] && !changes['FocusRecordID'].isFirstChange()) {
      this.SetFocusRoot(this.FocusRecordID);
    } else if (changes['ZoomLevel'] && !changes['ZoomLevel'].isFirstChange() && this.ZoomLevel !== undefined) {
      if (this.Canvas && Math.abs(this.ZoomLevel - this.Canvas.ZoomLevel) > ZOOM_PERSIST_EPSILON) {
        this.Canvas.SetZoomLevel(this.ZoomLevel, false);
      }
    }
  }

  public ngOnDestroy(): void {
    this.isDestroyed = true;
    this.loadGeneration++;
  }

  // ---- Data Loading & Node Mapping ----

  public async LoadData(): Promise<void> {
    if (this.isDestroyed || !this.Config?.EntityName) return;
    const generation = ++this.loadGeneration;
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr?.markForCheck();

    try {
      this.resolveEntityInfo();
      if (this.Data) {
        this.BuildTreeFromData(this.Data);
        return;
      }
      const targetEntityName = this.entityInfo ? this.entityInfo.Name : this.Config.EntityName;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView({
        EntityName: targetEntityName,
        ExtraFilter: this.Config.ExtraFilter || '',
        OrderBy: this.Config.OrderBy || this.defaultOrderBy(),
        ResultType: 'simple' as const,
        MaxRows: this.Config.MaxRows ?? 0,
      });
      if (this.isDestroyed || generation !== this.loadGeneration) return;
      if (!result.Success) {
        this.ErrorMessage = result.ErrorMessage || 'Failed to load hierarchy data.';
        return;
      }
      this.BuildTreeFromData((result.Results as Record<string, unknown>[]) ?? []);
    } catch (err) {
      if (this.isDestroyed || generation !== this.loadGeneration) return;
      this.ErrorMessage = err instanceof Error ? err.message : 'Error loading hierarchy tree.';
    } finally {
      if (!this.isDestroyed && generation === this.loadGeneration) {
        this.Loading = false;
        this.cdr?.markForCheck();
      }
    }
  }

  public BuildTreeFromData(items: Record<string, unknown>[]): void {
    this.nodeMap.clear();
    this.AllNodes = [];
    this.ancestorCycleWarned = false;
    this.RootNodes = [];
    this.SelectedNode = null;
    this.FocusedNode = null;

    const parentFieldName = this.resolveParentFieldName();
    const nameFieldName = this.resolveNameFieldName();

    for (const item of items) {
      const { pk, id } = this.extractPrimaryKey(item);
      const rawParent = this.getItemValue(item, parentFieldName);
      const parentId = rawParent != null && String(rawParent).trim() !== '' ? String(rawParent) : null;
      const name = String(this.getItemValue(item, nameFieldName) ?? this.getItemValue(item, 'Name') ?? 'Unnamed');
      const subtitleRaw = this.getItemValue(item, this.Config?.SubtitleField);
      const iconRaw = this.getItemValue(item, this.Config?.IconField);
      const colorRaw = this.getItemValue(item, this.Config?.ColorField);

      const node: HierarchyNodeData = {
        ID: id,
        PrimaryKey: pk,
        Name: name,
        Subtitle: subtitleRaw != null ? String(subtitleRaw) : undefined,
        Icon: iconRaw != null ? String(iconRaw) : this.Config?.DefaultIcon,
        Color: colorRaw != null ? String(colorRaw) : this.Config?.DefaultColor,
        ParentID: parentId,
        DirectChildCount: 0,
        TotalDescendantCount: 0,
        Depth: 0,
        IsExpanded: true,
        IsSelected: false,
        IsHighlighted: false,
        IsFocusRoot: false,
        Record: item,
        Children: [],
      };
      this.nodeMap.set(NormalizeUUID(id), node);
      this.AllNodes.push(node);
    }

    const roots: HierarchyNodeData[] = [];
    for (const node of this.AllNodes) {
      if (node.ParentID && this.nodeMap.has(NormalizeUUID(node.ParentID))) {
        const parent = this.nodeMap.get(NormalizeUUID(node.ParentID))!;
        if (!this.wouldCreateCycle(node, parent)) parent.Children.push(node);
        else roots.push(node);
      } else {
        roots.push(node);
      }
    }
    for (const root of roots) this.computeSubtreeMetrics(root, 0);
    for (const node of this.AllNodes) node._allChildren = [...node.Children];
    this.RootNodes = roots;

    const activeId = this.EffectiveActiveRecordID;
    if (activeId) {
      const active = this.nodeMap.get(NormalizeUUID(activeId));
      if (active) {
        active.IsSelected = true;
        this.SelectedNode = active;
      }
    }
    if (this.EffectiveFocusRecordID) {
      const focused = this.nodeMap.get(NormalizeUUID(this.EffectiveFocusRecordID));
      if (focused) {
        focused.IsFocusRoot = true;
        this.FocusedNode = focused;
      }
    }

    this.CanvasNodes = this.AllNodes.map((n) => ({
      ID: n.ID,
      Name: n.Name,
      ParentID: n.ParentID ?? null,
      Subtitle: n.Subtitle,
      Icon: n.Icon,
      Color: n.Color,
      Data: n.Record,
    }));
    this.cdr?.markForCheck();
  }

  /** @deprecated Use {@link BuildTreeFromData}. */
  public buildTreeFromData(items: Record<string, unknown>[]): void {
    this.BuildTreeFromData(items);
  }

  // ---- Public Control API ----

  public async Refresh(): Promise<void> {
    await this.LoadData();
  }

  public SetOrientation(orientation: HierarchyTreeOrientation): void {
    this.Config = { ...this.Config, Orientation: orientation };
    this.Canvas?.SetOrientation(orientation);
  }

  public SetFocusRoot(recordId?: string): void {
    if (!recordId) {
      this.ResetFocus();
      return;
    }
    const target = this.nodeMap.get(NormalizeUUID(recordId));
    if (!target) return;
    for (const n of this.AllNodes) n.IsFocusRoot = false;
    target.IsFocusRoot = true;
    this.FocusedNode = target;
    this.Canvas?.SetFocusRoot(target.ID);
  }

  public ResetFocus(): void {
    for (const n of this.AllNodes) n.IsFocusRoot = false;
    this.FocusedNode = null;
    this.Canvas?.ResetFocus();
  }

  public ExpandAll(): void {
    this.Canvas?.ExpandAll();
  }

  public CollapseAll(): void {
    this.Canvas?.CollapseAll();
  }

  public ZoomIn(): void {
    this.Canvas?.ZoomIn();
  }

  public ZoomOut(): void {
    this.Canvas?.ZoomOut();
  }

  public FitToView(): void {
    this.Canvas?.FitToView();
  }

  public ExportAsSVG(): string {
    return this.Canvas?.ExportAsSVG() ?? '';
  }

  public async ExportAsPNG(options?: {
    Scale?: number;
    TransparentBackground?: boolean;
  }): Promise<HierarchyCanvasPngExportResult | null> {
    return this.Canvas ? this.Canvas.ExportAsPNG(options) : null;
  }

  public GetRecordAttributes(nodeId: string): { key: string; label: string; value: string }[] {
    const node = this.nodeMap.get(NormalizeUUID(nodeId));
    if (!node?.Record) return [];
    const skip = new Set(['id', 'parentid', 'parentproductcategoryid', 'parentcategoryid', 'name', 'createdat', 'updatedat']);
    const entries: { key: string; label: string; value: string }[] = [];
    for (const [k, v] of Object.entries(node.Record)) {
      if (skip.has(k.toLowerCase()) || k.startsWith('__mj_') || v == null) continue;
      const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (!str.trim()) continue;
      entries.push({ key: k, label: k.replace(/([A-Z])/g, ' $1').trim(), value: str });
    }
    return entries.slice(0, 8);
  }

  public NavigateToRecord(node: HierarchyNodeData, event?: MouseEvent): void {
    const entityName = this.entityInfo ? this.entityInfo.Name : this.Config.EntityName;
    const navEvent: RecordNavigationEvent = {
      Kind: 'record',
      EntityName: entityName,
      PrimaryKey: node.PrimaryKey,
      OpenInNewTab: event ? event.ctrlKey || event.metaKey : false,
    };
    this.Navigate.emit(navEvent);
  }

  // ---- Canvas Event Bridges ----

  public OnCanvasNodeClick(evt: HierarchyNodeInteractionEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    this.SelectedNode = node;
    const mouseEvt = evt.DomEvent instanceof MouseEvent ? evt.DomEvent : undefined;
    this.NodeClick.emit({ Node: node, OriginalEvent: mouseEvt });
    this.NodeSelect.emit({ Node: node, OriginalEvent: mouseEvt });
  }

  public OnCanvasNodeDoubleClick(evt: HierarchyNodeInteractionEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    const mouseEvt = evt.DomEvent instanceof MouseEvent ? evt.DomEvent : undefined;
    this.NodeDoubleClick.emit({ Node: node, OriginalEvent: mouseEvt });
    this.NavigateToRecord(node, mouseEvt);
  }

  public OnCanvasBeforeExpand(evt: BeforeHierarchyNodeExpandEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    const legacy = new CancelableHierarchyNodeEvent(node);
    this.BeforeNodeExpand.emit(legacy);
    if (legacy.Cancel) {
      evt.Cancel = true;
      evt.CancelReason = legacy.CancelReason;
    }
  }

  public OnCanvasAfterExpand(evt: AfterHierarchyNodeExpandEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    node.IsExpanded = true;
    this.AfterNodeExpand.emit({ Node: node });
  }

  public OnCanvasBeforeCollapse(evt: BeforeHierarchyNodeCollapseEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    const legacy = new CancelableHierarchyNodeEvent(node);
    this.BeforeNodeCollapse.emit(legacy);
    if (legacy.Cancel) {
      evt.Cancel = true;
      evt.CancelReason = legacy.CancelReason;
    }
  }

  public OnCanvasAfterCollapse(evt: AfterHierarchyNodeCollapseEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    node.IsExpanded = false;
    this.AfterNodeCollapse.emit({ Node: node });
  }

  public OnCanvasBeforeReparent(
    evt: BeforeNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>,
  ): void {
    this.BeforeNodeReparent.emit(evt);
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    const newParent = evt.NewParentID ? this.nodeMap.get(NormalizeUUID(evt.NewParentID)) ?? null : null;
    const legacy = new CancelableReparentEvent(node, evt.OldParentID, evt.NewParentID, newParent);
    this.BeforeReparent.emit(legacy);
    if (legacy.Cancel) {
      evt.Cancel = true;
      evt.CancelReason = legacy.CancelReason;
    }
  }

  public OnCanvasAfterReparent(
    evt: AfterNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>,
  ): void {
    this.AfterNodeReparent.emit(evt);
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    node.ParentID = evt.NewParentID;
    const newParent = evt.NewParentID ? this.nodeMap.get(NormalizeUUID(evt.NewParentID)) ?? null : null;
    this.AfterReparent.emit({
      Node: node,
      OldParentID: evt.OldParentID,
      NewParentID: evt.NewParentID,
      NewParentNode: newParent,
    });
  }

  public OnCanvasAfterFocusChange(evt: AfterFocusChangeEventArgs): void {
    for (const n of this.AllNodes) n.IsFocusRoot = evt.NextFocusID != null && UUIDsEqual(n.ID, evt.NextFocusID);
    this.FocusedNode = evt.NextFocusID ? this.nodeMap.get(NormalizeUUID(evt.NextFocusID)) ?? null : null;
  }

  public OnCanvasNodeAction(evt: HierarchyNodeActionEventArgs): void {
    const node = this.nodeMap.get(NormalizeUUID(evt.Node.ID));
    if (!node) return;
    this.NodeAction.emit({ Node: node, Action: evt.Action });
    if (evt.Action === 'open') {
      this.NavigateToRecord(node, evt.DomEvent instanceof MouseEvent ? evt.DomEvent : undefined);
    }
  }

  public OnCanvasOrientationChange(evt: HierarchyOrientationChangeEventArgs): void {
    this.Config = { ...this.Config, Orientation: evt.NextOrientation };
    this.OrientationChange.emit(evt.NextOrientation);
  }

  public OnCanvasZoomChange(scale: number): void {
    this.ZoomLevel = scale;
    this.ZoomChange.emit(scale);
  }

  // ---- Private Helpers ----

  private initializeConfig(): void {
    if (!this.Config) return;
    this.Config = {
      DefaultIcon: 'fa-solid fa-sitemap',
      DefaultColor: 'var(--mj-brand-primary)',
      Orientation: 'top-to-bottom',
      NodeStyle: 'card',
      AllowDragDropReparent: false,
      AllowNodeActions: true,
      ShowSearch: true,
      ShowToolbar: true,
      NodeWidth: 230,
      NodeHeight: 90,
      SiblingSpacing: 40,
      LevelSpacing: 75,
      Height: '100%',
      MinHeight: '500px',
      NavigateOnNodeClick: true,
      AutoRootFocus: true,
      ...this.Config,
    };
  }

  private hasDataConfigChanged(newConfig?: HierarchyTreeConfig): boolean {
    if (!newConfig) return false;
    const prev = this.previousConfigState;
    const changed =
      prev.EntityName !== newConfig.EntityName ||
      prev.ExtraFilter !== newConfig.ExtraFilter ||
      prev.OrderBy !== newConfig.OrderBy ||
      prev.MaxRows !== newConfig.MaxRows ||
      prev.ParentField !== newConfig.ParentField;
    if (changed) {
      this.previousConfigState = {
        EntityName: newConfig.EntityName,
        ExtraFilter: newConfig.ExtraFilter,
        OrderBy: newConfig.OrderBy,
        MaxRows: newConfig.MaxRows,
        ParentField: newConfig.ParentField,
      };
    }
    return changed;
  }

  private resolveEntityInfo(): void {
    const configLower = this.Config.EntityName.toLowerCase();
    const stripped = this.Config.EntityName.replace(/^mj[:_\s]+/i, '').trim().toLowerCase();
    this.entityInfo =
      this.ProviderToUse.Entities.find((e) => {
        const nameLower = e.Name.toLowerCase();
        return nameLower === configLower || e.Name.replace(/^mj[:_\s]+/i, '').trim().toLowerCase() === stripped;
      }) ?? null;
  }

  private resolveParentFieldName(): string {
    if (this.Config?.ParentField) return this.Config.ParentField;
    const selfFk = this.entityInfo?.Fields.find(
      (f) => f.RelatedEntity && f.RelatedEntity.toLowerCase() === this.entityInfo!.Name.toLowerCase(),
    );
    return selfFk?.Name ?? 'ParentID';
  }

  /** By name, unless the current user may not read it: the server refuses to sort by a hidden field. */
  private defaultOrderBy(): string {
    const name = this.resolveNameFieldName();
    const readable = this.entityInfo?.IsFieldReadableByUser(name, this.ProviderToUse.CurrentUser) ?? true;
    return readable ? `${name} ASC` : '';
  }

  private resolveNameFieldName(): string {
    if (this.Config?.NameField) return this.Config.NameField;
    return this.entityInfo?.NameField?.Name ?? 'Name';
  }

  private extractPrimaryKey(item: Record<string, unknown>): { pk: CompositeKey; id: string } {
    const pk =
      this.entityInfo && this.entityInfo.PrimaryKeys.length > 0
        ? new CompositeKey(this.entityInfo.PrimaryKeys.map((k) => new KeyValuePair(k.Name, this.getItemValue(item, k.Name))))
        : CompositeKey.FromID(this.getItemValue(item, 'ID') ?? this.getItemValue(item, 'id') ?? ''); // first-pk-ok: fallback only when no entity metadata exists
    return { pk, id: pk.ToCompactURLSegment() };
  }

  private getItemValue(item: Record<string, unknown>, fieldName?: string): unknown {
    if (!item || !fieldName) return undefined;
    if (item[fieldName] !== undefined) return item[fieldName];
    const lower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(item)) {
      if (k.toLowerCase() === lower) return v;
    }
    return undefined;
  }

  private wouldCreateCycle(node: HierarchyNodeData, proposedParent: HierarchyNodeData): boolean {
    if (UUIDsEqual(proposedParent.ID, node.ID)) return true;
    for (const ancestor of this.ancestorChain(proposedParent)) {
      if (UUIDsEqual(ancestor.ID, node.ID)) return true;
    }
    return false;
  }

  /**
   * Yields `start`'s ancestors by following `ParentID` through `nodeMap`, nearest first. The data
   * can hold parent cycles (A -> B -> A), so the walk stops when an ID repeats instead of looping
   * forever; it warns once per build when it does.
   */
  private *ancestorChain(start: HierarchyNodeData): Generator<HierarchyNodeData> {
    const visited = new Set<string>([NormalizeUUID(start.ID)]);
    let parentId = start.ParentID;
    while (parentId) {
      const key = NormalizeUUID(parentId);
      const parent = this.nodeMap.get(key);
      if (!parent) return;
      if (visited.has(key)) {
        if (!this.ancestorCycleWarned) {
          this.ancestorCycleWarned = true;
          console.warn(`[HierarchyTree] Circular parent chain detected at ${parent.ID}. Stopping the ancestor walk.`);
        }
        return;
      }
      visited.add(key);
      yield parent;
      parentId = parent.ParentID;
    }
  }

  private computeSubtreeMetrics(node: HierarchyNodeData, depth: number): number {
    node.Depth = depth;
    node.DirectChildCount = node.Children.length;
    let descendants = node.Children.length;
    for (const child of node.Children) {
      descendants += this.computeSubtreeMetrics(child, depth + 1);
    }
    node.TotalDescendantCount = descendants;
    return descendants;
  }
}
