import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ClusterViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import {
  ClusterScatterCanvasComponent,
  DEFAULT_CLUSTER_SCATTER_COLORS,
  type AfterPointClickEventArgs,
  type BeforePointClickEventArgs,
  type ClusterScatterCluster,
  type ClusterScatterPoint,
} from '@memberjunction/ng-cluster-scatter';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Cluster renderer (`ClusterViewType`) powered by pure L1A `<mj-cluster-scatter-canvas>`. */
@Component({
  standalone: true,
  selector: 'mj-cluster-data-renderer',
  imports: [ClusterScatterCanvasComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-cluster-scatter-canvas
      [Points]="Points"
      [Clusters]="Clusters"
      [ColorBy]="Config.colorBy ?? 'cluster'"
      [ShowConvexHulls]="Config.showConvexHulls ?? true"
      [ShowOutlierCallouts]="Config.showOutlierCallouts ?? true"
      [ShowSemanticLabels]="Config.showSemanticLabels ?? true"
      [IsLoading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforePointClick)="OnBeforePointClick($event)"
      (AfterPointClick)="OnAfterPointClick($event)"
      (OpenRecordRequested)="OnOpenPoint($event)">
    </mj-cluster-scatter-canvas>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 360px; }`],
})
export class ClusterDataRendererComponent extends BaseDataRendererComponent<ClusterViewConfigSpec> {
  public readonly ViewTypeName = 'Cluster' as const;

  public Points: ClusterScatterPoint[] = [];
  public Clusters: ClusterScatterCluster[] = [];

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const numericFields = fields.filter((f) => f.DataType === 'number');
    const xField = numericFields[0]?.Name ?? '';
    const yField = numericFields[1]?.Name ?? xField;
    const categoryField = fields.find((f) => f.SemanticRole === 'category' || f.SemanticRole === 'status')?.Name ?? '';
    const titleField = this.TitleField;

    const clusterIdMap = new Map<string, number>();
    const counts = new Map<number, number>();
    const points: ClusterScatterPoint[] = [];

    this.SafeRows.forEach((rec, idx) => {
      const rawX = Number(xField ? rec[xField] : idx);
      const rawY = Number(yField ? rec[yField] : idx);
      const catLabel = categoryField && rec[categoryField] != null ? String(rec[categoryField]) : 'Cluster 1';
      let cid = clusterIdMap.get(catLabel);
      if (cid === undefined) {
        cid = clusterIdMap.size;
        clusterIdMap.set(catLabel, cid);
      }
      counts.set(cid, (counts.get(cid) ?? 0) + 1);
      points.push({
        X: Number.isFinite(rawX) ? rawX : idx,
        Y: Number.isFinite(rawY) ? rawY : 0,
        ClusterId: cid,
        Label: String(rec[titleField] ?? `Item ${idx + 1}`),
        VectorKey: this.GetRowKey(rec, idx),
        Metadata: rec,
      });
    });

    this.Points = points;
    this.Clusters = Array.from(clusterIdMap.entries()).map(([label, id]) => ({
      Id: id,
      Label: label,
      Color: DEFAULT_CLUSTER_SCATTER_COLORS[id % DEFAULT_CLUSTER_SCATTER_COLORS.length],
      MemberCount: counts.get(id) ?? 0,
    }));
  }

  public OnBeforePointClick(args: BeforePointClickEventArgs<ClusterScatterCanvasComponent>): void {
    const rec = (args.Point.Metadata ?? {}) as DisplayRecord;
    const fwd = new DataViewerRowEventArgs(this, rec, args.Point.VectorKey);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterPointClick(args: AfterPointClickEventArgs<ClusterScatterCanvasComponent>): void {
    const rec = (args.Point.Metadata ?? {}) as DisplayRecord;
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, args.Point.VectorKey, -1, false, [args.Point.VectorKey]));
  }

  public OnOpenPoint(point: ClusterScatterPoint): void {
    const rec = (point.Metadata ?? {}) as DisplayRecord;
    const fwd = new DataViewerRowEventArgs(this, rec, point.VectorKey);
    this.BeforeRowOpen.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, point.VectorKey));
    }
  }
}
