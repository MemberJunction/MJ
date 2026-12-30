import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { DisplayRecord, GraphViewConfigSpec, IDatasetSchema } from '@memberjunction/display-core';
import {
  GraphViewComponent,
  type BeforeNodeSelectEventArgs,
  type BeforeSendToDiagramEventArgs,
  type GraphEdge,
  type GraphNode,
  type GraphSelectionChangedEventArgs,
  type NodeSelectedEventArgs,
  type SendToDiagramEventArgs,
} from '@memberjunction/ng-graph-view';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Graph renderer (`GraphViewType`) powered by pure L1A `<mj-graph-view>`. */
@Component({
  standalone: true,
  selector: 'mj-graph-data-renderer',
  imports: [GraphViewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-graph-view
      [Title]="EffectiveSchema?.DisplayName ?? EffectiveSchema?.Name ?? 'Relationship Graph'"
      [Nodes]="Nodes"
      [Edges]="Edges"
      [LayoutMode]="Config.layoutMode ?? 'force'"
      [MaxHopDistance]="Config.maxHops ?? 2"
      [FocalNodeId]="Config.focusNodeId ?? undefined"
      [SelectedNodeId]="SelectedKeys.length > 0 ? SelectedKeys[SelectedKeys.length - 1] : undefined"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      [EnableSendToDiagram]="EnableSendToDiagram"
      [SendToDiagramBusy]="SendToDiagramBusy"
      (BeforeNodeSelect)="OnBeforeNodeSelect($event)"
      (NodeSelected)="OnNodeSelected($event)"
      (SelectionChanged)="OnSelectionChanged($event)"
      (BeforeSendToDiagram)="BeforeSendToDiagram.emit($event)"
      (SendToDiagramRequested)="SendToDiagramRequested.emit($event)">
    </mj-graph-view>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 400px; }`],
})
export class GraphDataRendererComponent extends BaseDataRendererComponent<GraphViewConfigSpec> {
  public readonly ViewTypeName = 'Graph' as const;

  /** Opt-in flag (§5.8): disabled by default in general data-viewer hosts. */
  @Input() public EnableSendToDiagram: boolean = false;
  @Input() public SendToDiagramBusy: boolean = false;
  @Output() public BeforeSendToDiagram = new EventEmitter<BeforeSendToDiagramEventArgs<GraphViewComponent>>();
  @Output() public SendToDiagramRequested = new EventEmitter<SendToDiagramEventArgs<GraphViewComponent>>();

  public Nodes: GraphNode<DisplayRecord>[] = [];
  public Edges: GraphEdge<DisplayRecord>[] = [];

  private lastBuiltRowsRef: DisplayRecord[] | null = null;
  private lastBuiltConfigRef: GraphViewConfigSpec | null = null;
  private lastBuiltSchemaRef: IDatasetSchema | null = null;

  protected override OnRendererInputsChanged(): void {
    if (
      this.lastBuiltRowsRef === this.SafeRows &&
      this.lastBuiltConfigRef === this.Config &&
      this.lastBuiltSchemaRef === this.EffectiveSchema
    ) {
      return;
    }
    this.lastBuiltRowsRef = this.SafeRows;
    this.lastBuiltConfigRef = this.Config;
    this.lastBuiltSchemaRef = this.EffectiveSchema;

    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const sourceField =
      this.Config.sourceField ??
      fields.find((f) => f.SemanticRole === 'source-key')?.Name ??
      this.EffectiveSchema?.Hints?.DefaultSourceKeyField ??
      '';
    const targetField =
      this.Config.targetField ??
      fields.find((f) => f.SemanticRole === 'target-key')?.Name ??
      this.EffectiveSchema?.Hints?.DefaultTargetKeyField ??
      '';

    if (!sourceField || !targetField) {
      this.Nodes = [];
      this.Edges = [];
      return;
    }

    const edgeLabelField = this.Config.edgeLabelField;
    const categoryField = this.Config.nodeCategoryField;
    const hiddenCategories = new Set((this.Config.hiddenCategories ?? []).map((c) => c.toLowerCase()));
    const nodeMap = new Map<string, GraphNode<DisplayRecord>>();
    const edges: GraphEdge<DisplayRecord>[] = [];

    this.SafeRows.forEach((rec, idx) => {
      const srcVal = rec[sourceField];
      const tgtVal = rec[targetField];
      if (srcVal == null || tgtVal == null) return;
      const srcId = String(srcVal).trim();
      const tgtId = String(tgtVal).trim();
      if (!srcId || !tgtId) return;

      const cat =
        categoryField && rec[categoryField] != null ? String(rec[categoryField]) : 'custom';
      if (hiddenCategories.has(cat.toLowerCase())) return;

      if (!nodeMap.has(srcId)) {
        nodeMap.set(srcId, { ID: srcId, Label: srcId, Category: cat, Data: rec });
      }
      if (!nodeMap.has(tgtId)) {
        nodeMap.set(tgtId, { ID: tgtId, Label: tgtId, Category: cat, Data: rec });
      }
      edges.push({
        ID: this.GetRowKey(rec, idx),
        SourceID: srcId,
        TargetID: tgtId,
        Label: edgeLabelField && rec[edgeLabelField] != null ? String(rec[edgeLabelField]) : 'Connected',
        Direction: this.Config.directedEdges === false ? 'undirected' : 'directed',
        Data: rec,
      });
    });

    this.Nodes = Array.from(nodeMap.values());
    this.Edges = edges;
  }

  public OnBeforeNodeSelect(args: BeforeNodeSelectEventArgs): void {
    const rec = (args.Node.Data as DisplayRecord | undefined) ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, args.Node.ID);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnNodeSelected(args: NodeSelectedEventArgs): void {
    const rec = (args.Node.Data as DisplayRecord | undefined) ?? {};
    const sourceSelectedIds =
      args.Source instanceof GraphViewComponent && args.Source.SelectedNodeIds.length > 0
        ? args.Source.SelectedNodeIds
        : [args.Node.ID];
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, args.Node.ID, -1, false, sourceSelectedIds));
  }

  public OnSelectionChanged(args: GraphSelectionChangedEventArgs<GraphViewComponent>): void {
    this.SelectionChange.emit([...args.SelectedNodeIds]);
  }
}
