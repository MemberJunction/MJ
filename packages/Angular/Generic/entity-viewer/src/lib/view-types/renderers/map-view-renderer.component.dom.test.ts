import { describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { MapViewRendererComponent } from './map-view-renderer.component';

function makeGeoEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-MAP-01',
    Name: 'Locations',
    DisplayName: 'Locations',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true },
      { ID: 'F3', Name: 'Region', DisplayName: 'Region', Type: 'nvarchar', AllowsNull: true, DefaultInView: true },
      { ID: 'F4', Name: '__mj_Latitude', DisplayName: 'Latitude', Type: 'decimal', AllowsNull: true, ExtendedType: 'GeoLatitude' },
      { ID: 'F5', Name: '__mj_Longitude', DisplayName: 'Longitude', Type: 'decimal', AllowsNull: true, ExtendedType: 'GeoLongitude' },
    ],
  });
}

describe('MapViewRendererComponent (DOM)', () => {
  it('renders empty state gracefully when no entity is provided', () => {
    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = null;
      },
    });
    const empty = query(fixture, 'mj-empty-state');
    expect(empty).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('No entity selected to map.');
  });

  it('computes spatial health, renders color legend, filters bounding-box into drill-down, and opens pin preview card', () => {
    const entity = makeGeoEntity();
    const records: Record<string, unknown>[] = [
      { ID: '1', Name: 'NYC HQ', Region: 'East', __mj_Latitude: 40.71, __mj_Longitude: -74.0 },
      { ID: '2', Name: 'SF Office', Region: 'West', __mj_Latitude: 37.77, __mj_Longitude: -122.41 },
      { ID: '3', Name: 'Remote', Region: 'West', __mj_Latitude: null, __mj_Longitude: null },
    ];

    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = { renderMode: 'cluster', colorByField: 'Region' };
      },
    });

    const healthPill = query(fixture, '[data-testid="map-spatial-health-pill"]');
    expect(healthPill?.textContent).toContain('2/3 Geocoded');
    expect(healthPill?.textContent).toContain('1 Unmapped');

    expect(queryAll(fixture, '[data-testid="map-legend-item"]').length).toBe(2);

    // Spatial bounding-box filter opens drill-down tab with NYC HQ only
    const matched = fixture.componentInstance.ApplySpatialBoundsFilter({
      North: 42,
      South: 39,
      East: -72,
      West: -76,
    });
    fixture.detectChanges();
    expect(matched.length).toBe(1);
    expect(matched[0]['Name']).toBe('NYC HQ');
    expect(query(fixture, '[data-testid="map-drilldown-panel"]')).not.toBeNull();

    // Clicking marker opens preview card and "Open Record" emits recordOpened
    const opened = capture(fixture.componentInstance.recordOpened);
    fixture.componentInstance.OnMarkerClick({
      RecordID: '1',
      Latitude: 40.71,
      Longitude: -74.0,
      Record: records[0],
    });
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="map-pin-preview-card"]')).not.toBeNull();
    fixture.componentInstance.OpenPreviewRecord();
    expect(opened).toEqual([records[0]]);
  });

  it('resolves both fields once per scan and picks up changed overrides on the next one', () => {
    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: c => { c.entity = makeGeoEntity(); },
    });
    const c = fixture.componentInstance;
    const latitude = vi.spyOn(c, 'EffectiveLatitudeField', 'get');
    const longitude = vi.spyOn(c, 'EffectiveLongitudeField', 'get');
    try {
      c.config = {};
      expect(latitude).not.toHaveBeenCalled();
      expect(longitude).not.toHaveBeenCalled();
      const first = { ID: '1', __mj_Latitude: '0', __mj_Longitude: 0, North: '', East: 2 };
      const second = { ID: '2', __mj_Latitude: null, __mj_Longitude: 1, North: 0, East: '0' };
      const third = { ID: '3', __mj_Latitude: 20, __mj_Longitude: 'invalid', North: null, East: 3 };
      c.records = [first, second, third];
      c.config = {};
      expect(c.SpatialHealth.MappedCount).toBe(1);
      const bounds = { South: -1, West: -1, North: 1, East: 1 };
      expect(c.ApplySpatialBoundsFilter(bounds)).toEqual([first]);
      expect(c.ApplySpatialPolygonFilter([
        { Lat: -1, Lng: -1 }, { Lat: 1, Lng: 0 }, { Lat: -1, Lng: 1 },
      ])).toEqual([first]);
      c.OpenUnmappedDrilldown();
      expect(c.HydratedDrilldownTabs.find(t => t.Tab.id === 'map_unmapped')?.Records).toEqual([second, third]);
      expect(latitude).toHaveBeenCalledTimes(4);
      expect(longitude).toHaveBeenCalledTimes(4);

      c.config = { latitudeField: ' North ', longitudeField: ' East ' };
      expect(c.ApplySpatialBoundsFilter(bounds)).toEqual([second]);
      expect(latitude).toHaveBeenCalledTimes(6);
      expect(longitude).toHaveBeenCalledTimes(6);
    } finally {
      latitude.mockRestore();
      longitude.mockRestore();
    }
  });

  it('P1 #13: lasso area filter projects through live MapView viewport pixel-to-latlng API instead of fabricated record min/max extent', () => {
    const entity = makeGeoEntity();
    const records: Record<string, unknown>[] = [
      { ID: '1', Name: 'NYC HQ', Region: 'East', __mj_Latitude: 40.71, __mj_Longitude: -74.0 },
      { ID: '2', Name: 'SF Office', Region: 'West', __mj_Latitude: 37.77, __mj_Longitude: -122.41 },
      { ID: '3', Name: 'London Hub', Region: 'EMEA', __mj_Latitude: 51.5, __mj_Longitude: -0.12 },
    ];

    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
      },
    });
    const comp = fixture.componentInstance;

    // Simulate a panned & zoomed Leaflet viewport focused solely on London (50..53N, -2..2E),
    // far outside where an invented record-min/max linear interpolation would map those pixels!
    expect(comp.MapView).toBeDefined();
    vi.spyOn(comp.MapView!, 'GetMapContainerRect').mockReturnValue({
      left: 100,
      top: 50,
      right: 900,
      bottom: 650,
      width: 800,
      height: 600,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });
    const projectSpy = vi.spyOn(comp.MapView!, 'PixelRectToGeoBounds').mockReturnValue({
      North: 53,
      South: 50,
      West: -2,
      East: 2,
    });

    const overlayEl = document.createElement('div');
    vi.spyOn(overlayEl, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
      right: 900,
      bottom: 650,
      width: 800,
      height: 600,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    comp.IsLassoMode = true;
    comp.LassoBoxRect = { Left: 10, Top: 20, Width: 80, Height: 60 };
    comp.OnLassoPointerUp({ currentTarget: overlayEl } as unknown as PointerEvent);
    fixture.detectChanges();

    expect(projectSpy).toHaveBeenCalledWith({ MinX: 10, MinY: 20, MaxX: 90, MaxY: 80 });
    expect(comp.HydratedDrilldownTabs).toHaveLength(1);
    expect(comp.HydratedDrilldownTabs[0].Records.map((r) => r['Name'])).toEqual(['London Hub']);
  });

  it('P1 #13: lasso fails gracefully without fabricating bounds when MapView viewport projection is unavailable', () => {
    const entity = makeGeoEntity();
    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = [{ ID: '1', Name: 'NYC HQ', Region: 'East', __mj_Latitude: 40.71, __mj_Longitude: -74.0 }];
      },
    });
    const comp = fixture.componentInstance;
    vi.spyOn(comp.MapView!, 'PixelRectToGeoBounds').mockReturnValue(null);

    const overlayEl = document.createElement('div');
    comp.IsLassoMode = true;
    comp.LassoBoxRect = { Left: 10, Top: 10, Width: 50, Height: 50 };
    comp.OnLassoPointerUp({ currentTarget: overlayEl } as unknown as PointerEvent);

    expect(comp.HydratedDrilldownTabs).toHaveLength(0);
    expect(comp.config.spatialBoundsFilter).toBeUndefined();
  });

  it('P1-5: binds custom latitudeField & longitudeField into <mj-map-view> and SpatialHealth computation', () => {
    const entity = new EntityInfo({
      ID: 'E-MAP-02',
      Name: 'Sites',
      DisplayName: 'Sites',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true },
        { ID: 'F3', Name: 'LatitudeA', DisplayName: 'Primary Latitude', Type: 'decimal', AllowsNull: true },
        { ID: 'F4', Name: 'LongitudeA', DisplayName: 'Primary Longitude', Type: 'decimal', AllowsNull: true },
      ],
    });
    const records: Record<string, unknown>[] = [
      { ID: '1', Name: 'Site Alpha', LatitudeA: 37.7749, LongitudeA: -122.4194 },
      { ID: '2', Name: 'Site Unmapped', LatitudeA: null, LongitudeA: null },
    ];

    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = { latitudeField: 'LatitudeA', longitudeField: 'LongitudeA' };
      },
    });
    const comp = fixture.componentInstance;

    expect(comp.EffectiveLatitudeField).toBe('LatitudeA');
    expect(comp.EffectiveLongitudeField).toBe('LongitudeA');
    expect(comp.MapView?.LatitudeField).toBe('LatitudeA');
    expect(comp.MapView?.LongitudeField).toBe('LongitudeA');
    expect(comp.SpatialHealth.MappedCount).toBe(1);
    expect(comp.SpatialHealth.UnmappedCount).toBe(1);
  });

  it('syncs ActiveDisplayState.ClusterMarkers accurately from saved renderMode="cluster" and toggles live between Points and Cluster', () => {
    const entity = new EntityInfo({
      ID: 'E-MAP-03',
      Name: 'Organizations',
      DisplayName: 'Organizations',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true },
        { ID: 'F3', Name: '__mj_Latitude', DisplayName: 'Latitude', Type: 'decimal', AllowsNull: true },
        { ID: 'F4', Name: '__mj_Longitude', DisplayName: 'Longitude', Type: 'decimal', AllowsNull: true },
      ],
    });

    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = [
          { ID: '1', Name: 'Org A', __mj_Latitude: 40.71, __mj_Longitude: -74.0 },
          { ID: '2', Name: 'Org B', __mj_Latitude: 40.72, __mj_Longitude: -74.01 },
        ];
        // Saved view has renderMode='cluster' WITHOUT an explicit displayState object
        c.config = { renderMode: 'cluster' };
      },
    });
    const comp = fixture.componentInstance;

    expect(comp.SelectedStudioMode).toBe('cluster');
    expect(comp.ActiveRenderMode).toBe('point');
    expect(comp.ActiveDisplayState?.ClusterMarkers).toBe(true);
    expect(comp.MapView?.DisplayState?.ClusterMarkers).toBe(true);

    // Switch Cluster -> Points: produces a new ActiveDisplayState reference with ClusterMarkers=false
    const clusterRef = comp.ActiveDisplayState;
    comp.SetStudioMode('point');
    fixture.detectChanges();
    expect(comp.SelectedStudioMode).toBe('point');
    expect(comp.ActiveDisplayState).not.toBe(clusterRef);
    expect(comp.ActiveDisplayState?.ClusterMarkers).toBe(false);
    expect(comp.MapView?.DisplayState?.ClusterMarkers).toBe(false);

    // Pan/zoom persistence in Points mode never flips ClusterMarkers back to true
    comp.OnDisplayStateChange({ ZoomLevel: 6, CenterLat: 40.7, CenterLng: -74.0, ClusterMarkers: true });
    expect(comp.ActiveDisplayState?.ClusterMarkers).toBe(false);
  });
});
