import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import type { DisplayRecord, MapViewConfigSpec, MapViewRenderMode } from '@memberjunction/display-core';
import type { MapGeoResolver } from '@memberjunction/display-core/dom';
import {
  MapComponent,
  type AfterMarkerSelectEventArgs,
  type AfterRegionSelectEventArgs,
  type AfterRenderModeChangeEventArgs,
  type BeforeMarkerSelectEventArgs,
  type StandaloneMapRenderMode,
} from '@memberjunction/ng-map';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { BuildRowKey, FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Map renderer (`MapViewType`) powered by pure L1A `<mj-map>` and `@memberjunction/geo-maps`. */
@Component({
  standalone: true,
  selector: 'mj-map-data-renderer',
  imports: [MapComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-map
      [Records]="SafeRows"
      [LatitudeField]="ResolvedLatField"
      [LongitudeField]="ResolvedLngField"
      [RenderMode]="ResolvedRenderMode"
      [ClusterMarkers]="ResolvedClusterEnabled"
      [GeoResolver]="GeoResolver ?? undefined"
      [TotalRecordCount]="TotalRowCount || SafeRows.length"
      [SelectedRecordID]="SelectedKeys.length > 0 ? SelectedKeys[0] : null"
      [GetRecordId]="RecordIdFn"
      [GetRecordName]="RecordNameFn"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeMarkerSelect)="OnBeforeMarkerSelect($event)"
      (AfterMarkerSelect)="OnAfterMarkerSelect($event)"
      (AfterMarkerOpen)="OnAfterMarkerOpen($event)"
      (AfterRegionSelect)="OnAfterRegionSelect($event)"
      (AfterRenderModeChange)="OnAfterRenderModeChange($event)">
    </mj-map>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 360px; }`],
})
export class MapDataRendererComponent extends BaseDataRendererComponent<MapViewConfigSpec> {
  public readonly ViewTypeName = 'Map' as const;

  @Input() public GeoResolver?: MapGeoResolver | null;

  public ResolvedLatField = '__mj_Latitude';
  public ResolvedLngField = '__mj_Longitude';

  public get ResolvedRenderMode(): StandaloneMapRenderMode {
    const mode = this.Config.renderMode;
    if (mode === 'choropleth' || mode === 'heatmap' || mode === 'point') {
      return mode;
    }
    return 'point';
  }

  public get ResolvedClusterEnabled(): boolean {
    return this.Config.renderMode === 'cluster' || Boolean(this.Config.clusterEnabled);
  }

  public readonly RecordIdFn = (rec: Record<string, unknown>): string =>
    BuildRowKey(rec as DisplayRecord, this.Schema);

  public readonly RecordNameFn = (rec: Record<string, unknown>): string => {
    const labelField = this.Config.labelField ?? this.TitleField;
    return String(rec[labelField] ?? this.RecordIdFn(rec));
  };

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    this.ResolvedLatField =
      this.Config.latitudeField ??
      fields.find((f) => f.SemanticRole === 'latitude')?.Name ??
      fields.find((f) => /lat(itude)?$/i.test(f.Name))?.Name ??
      '__mj_Latitude';
    this.ResolvedLngField =
      this.Config.longitudeField ??
      fields.find((f) => f.SemanticRole === 'longitude')?.Name ??
      fields.find((f) => /(lng|lon|longitude)$/i.test(f.Name))?.Name ??
      '__mj_Longitude';
  }

  public OnBeforeMarkerSelect(args: BeforeMarkerSelectEventArgs<MapComponent>): void {
    const rec = (args.Record ?? {}) as DisplayRecord;
    const key = args.RecordID || this.GetRowKey(rec);
    const fwd = new DataViewerRowEventArgs(this, rec, key);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterMarkerSelect(args: AfterMarkerSelectEventArgs<MapComponent>): void {
    const rec = (args.Record ?? {}) as DisplayRecord;
    const key = args.RecordID || this.GetRowKey(rec);
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, key, -1, false, [key]));
  }

  public OnAfterMarkerOpen(args: AfterMarkerSelectEventArgs<MapComponent>): void {
    const rec = (args.Record ?? {}) as DisplayRecord;
    const key = args.RecordID || this.GetRowKey(rec);
    const before = new DataViewerRowEventArgs(this, rec, key, -1);
    this.BeforeRowOpen.emit(before);
    if (!before.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, key, -1));
    }
  }

  public OnAfterRegionSelect(args: AfterRegionSelectEventArgs<MapComponent>): void {
    const matched = (args.Records ?? []) as DisplayRecord[];
    this.DrilldownRequested.emit({
      Label: args.RegionName,
      AccentColor: 'var(--mj-viz-1)',
      Filters: [],
      Records: matched,
    });
  }

  public OnAfterRenderModeChange(args: AfterRenderModeChangeEventArgs<MapComponent>): void {
    const mode = args.NextMode;
    if (mode === 'point' || mode === 'choropleth' || mode === 'heatmap') {
      const next: MapViewConfigSpec = {
        ...this.Config,
        renderMode: mode as MapViewRenderMode,
      };
      this.ConfigChange.emit(next);
    }
  }
}
