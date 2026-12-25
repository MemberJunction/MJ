import {
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewChild,
} from '@angular/core';
import { EntityInfo, ResolveMapLatitudeField, ResolveMapLongitudeField } from '@memberjunction/core';
import { GeoDataEngine } from '@memberjunction/core-entities';
import * as MapCore from '@memberjunction/geo-maps';
import {
  AfterMarkerSelectEventArgs,
  AfterRegionSelectEventArgs,
  AfterRenderModeChangeEventArgs,
  MapComponent,
  MapViewportChangeEventArgs,
} from '@memberjunction/ng-map';
import {
  MapDisplayState,
  MapGeoBounds,
  MapGeoPoint,
  MapMarkerClickEvent,
  MapPixelRect,
  MapRegionClickEvent,
  MapRenderMode,
} from './map-view.types';

/**
 * L2A MemberJunction wrapper over pure L1A `<mj-map>` (`@memberjunction/ng-map`).
 * Supplies MJ `EntityInfo` field resolution (`GeoLatitude`/`GeoLongitude`),
 * composite primary-key/name resolvers, and `GeoDataEngine.Instance`.
 */
@Component({
  standalone: false,
  selector: 'mj-map-view',
  templateUrl: './map-view.component.html',
  styleUrls: ['./map-view.component.css'],
})
export class MapViewComponent implements OnInit {
  @ViewChild('innerMap', { static: false })
  public InnerMap?: MapComponent;

  private _entity!: EntityInfo;
  @Input()
  public get Entity(): EntityInfo {
    return this._entity;
  }
  public set Entity(value: EntityInfo) {
    const changed = this._entity !== undefined && this._entity !== value;
    this._entity = value;
    this.normalizedRecords = this.normalizeRecords(this._records);
    if (changed) {
      this.InnerMap?.Reinitialize();
    }
  }

  private _records: Record<string, unknown>[] = [];
  private normalizedRecords: Record<string, unknown>[] = [];
  @Input()
  public get Records(): Record<string, unknown>[] {
    return this._records;
  }
  public set Records(value: Record<string, unknown>[]) {
    this._records = value ?? [];
    this.normalizedRecords = this.normalizeRecords(this._records);
  }

  /** Latitude field override; auto-resolves `ExtendedType='GeoLatitude'` when left default. */
  @Input() LatitudeField: string = '__mj_Latitude';
  /** Longitude field override; auto-resolves `ExtendedType='GeoLongitude'` when left default. */
  @Input() LongitudeField: string = '__mj_Longitude';
  /** Active render mode. */
  @Input() RenderMode: MapRenderMode = 'point';
  /** Field containing GeoJSON boundary data on each record. */
  @Input() BoundaryField: string = 'BoundaryGeoJSON';
  /** Persisted display state from UserView / Query. */
  @Input() DisplayState: Partial<MapDisplayState> | null = null;
  /** Total server record count before client-side cap. */
  @Input() TotalRecordCount: number = 0;

  @Output() MarkerClick = new EventEmitter<MapMarkerClickEvent>();
  @Output() RegionClick = new EventEmitter<MapRegionClickEvent>();
  @Output() DisplayStateChange = new EventEmitter<MapDisplayState>();
  @Output() RenderModeChange = new EventEmitter<MapRenderMode>();

  public readonly GeoResolver: MapCore.GeoResolver = GeoDataEngine.Instance;

  public readonly RecordIdResolver = (record: Record<string, unknown>): string => {
    const pkFields = this._entity?.PrimaryKeys ?? [];
    return pkFields.map((pk) => this.getField(record, pk.Name)).join('||');
  };

  public readonly RecordNameResolver = (record: Record<string, unknown>): string => {
    const nameField = this._entity?.NameField;
    return nameField ? String(this.getField(record, nameField.Name) ?? '') : 'Record';
  };

  public get NormalizedRecords(): Record<string, unknown>[] {
    return this.normalizedRecords;
  }

  public get EffectiveClusterMarkers(): boolean {
    return this.DisplayState?.ClusterMarkers === true;
  }

  public get IsTruncated(): boolean {
    return this.TotalRecordCount > 0 && this._records.length < this.TotalRecordCount;
  }

  public get HasBoundaryField(): boolean {
    if (!this._entity) return false;
    const fieldName = this.BoundaryField || 'BoundaryGeoJSON';
    return this._entity.Fields.some((f) => f.Name === fieldName);
  }

  public get EffectiveLatitudeField(): string {
    if (!this._entity) return this.LatitudeField || '__mj_Latitude';
    return ResolveMapLatitudeField(this._entity, this.LatitudeField);
  }

  public get EffectiveLongitudeField(): string {
    if (!this._entity) return this.LongitudeField || '__mj_Longitude';
    return ResolveMapLongitudeField(this._entity, this.LongitudeField);
  }

  public get IsLoading(): boolean {
    return this.InnerMap?.IsLoading ?? true;
  }
  public set IsLoading(value: boolean) {
    if (this.InnerMap) {
      this.InnerMap.IsLoading = value;
    }
  }

  public get MarkerCount(): number {
    return this.InnerMap?.MarkerCount ?? 0;
  }
  public set MarkerCount(value: number) {
    if (this.InnerMap) {
      this.InnerMap.MarkerCount = value;
    }
  }

  public ngOnInit(): void {
    if (this.RenderMode === 'boundary' && !this.HasBoundaryField) {
      this.RenderMode = 'point';
      this.RenderModeChange.emit(this.RenderMode);
    }
  }

  public SetRenderMode(mode: MapRenderMode): void {
    if (this.InnerMap) {
      this.InnerMap.SetRenderMode(mode);
    } else {
      this.RenderMode = mode;
      this.RenderModeChange.emit(mode);
    }
  }

  public ContainerPointToLatLng(x: number, y: number): MapGeoPoint | null {
    return this.InnerMap?.ContainerPointToLatLng(x, y) ?? null;
  }

  public PixelRectToGeoBounds(rect: MapPixelRect): MapGeoBounds | null {
    return this.InnerMap?.PixelRectToGeoBounds(rect) ?? null;
  }

  public GetMapContainerRect(): DOMRect | null {
    return this.InnerMap?.GetMapContainerRect() ?? null;
  }

  public OnAfterMarkerSelect(event: AfterMarkerSelectEventArgs<MapComponent>): void {
    this.MarkerClick.emit({
      RecordID: event.RecordID,
      Latitude: event.Latitude,
      Longitude: event.Longitude,
      Record: event.Record,
    });
  }

  public OnAfterRegionSelect(event: AfterRegionSelectEventArgs<MapComponent>): void {
    this.RegionClick.emit({
      RegionName: event.RegionName,
      GroupBy: event.GroupBy,
      RecordCount: event.RecordCount,
      Records: event.Records,
    });
  }

  public OnAfterRenderModeChange(event: AfterRenderModeChangeEventArgs<MapComponent>): void {
    this.RenderMode = event.NextMode;
    this.RenderModeChange.emit(event.NextMode);
  }

  public OnViewportChange(event: MapViewportChangeEventArgs<MapComponent>): void {
    this.DisplayStateChange.emit({
      ZoomLevel: event.State.ZoomLevel,
      CenterLat: event.State.CenterLat,
      CenterLng: event.State.CenterLng,
      ClusterMarkers: this.EffectiveClusterMarkers,
    });
  }

  private normalizeRecords(records: Record<string, unknown>[]): Record<string, unknown>[] {
    if (!this._entity) return records;
    const latField = this.EffectiveLatitudeField;
    const lngField = this.EffectiveLongitudeField;
    const boundaryField = this.BoundaryField || 'BoundaryGeoJSON';
    return records.map((rec) => {
      if (!('Get' in rec && typeof rec['Get'] === 'function')) {
        return rec;
      }
      const out: Record<string, unknown> = {
        [latField]: this.getField(rec, latField),
        [lngField]: this.getField(rec, lngField),
        [boundaryField]: this.getField(rec, boundaryField),
      };
      for (const pk of this._entity.PrimaryKeys ?? []) {
        out[pk.Name] = this.getField(rec, pk.Name);
      }
      if (this._entity.NameField) {
        out[this._entity.NameField.Name] = this.getField(rec, this._entity.NameField.Name);
      }
      return out;
    });
  }

  private getField(record: Record<string, unknown>, fieldName: string): unknown {
    if ('Get' in record && typeof record['Get'] === 'function') {
      return (record as { Get: (name: string) => unknown }).Get(fieldName);
    }
    return record[fieldName];
  }
}
