import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { MapViewType } from '../descriptors/map-view-type';
import { MapViewPropSheetComponent } from './map-view-prop-sheet.component';

function makeGeoEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-MAP-PS-01',
    Name: 'Locations',
    DisplayName: 'Locations',
    SupportsGeoCoding: true,
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', DisplayName: 'Location Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'Region', DisplayName: 'Region', Type: 'nvarchar', AllowsNull: true, Sequence: 2 },
      { ID: 'F4', Name: 'State', DisplayName: 'State', Type: 'nvarchar', AllowsNull: true, Sequence: 3 },
      { ID: 'F5', Name: 'Revenue', DisplayName: 'Revenue', Type: 'money', AllowsNull: true, Sequence: 4 },
      { ID: 'F6', Name: '__mj_Latitude', DisplayName: 'Latitude', Type: 'decimal', AllowsNull: true, Sequence: 5 },
      { ID: 'F7', Name: '__mj_Longitude', DisplayName: 'Longitude', Type: 'decimal', AllowsNull: true, Sequence: 6 },
      { ID: 'F8', Name: '__mj_CreatedAt', DisplayName: 'Created At', Type: 'datetimeoffset', AllowsNull: false, Sequence: 7 },
    ],
  });
}

describe('MapViewPropSheetComponent (DOM)', () => {
  it('is registered on MapViewType.PropSheetComponent', () => {
    const descriptor = new MapViewType();
    expect(descriptor.PropSheetComponent).toBe(MapViewPropSheetComponent);
  });

  it('renders map controls, exposes geo coordinate fields, and emits typed configChange updates', () => {
    const fixture = renderComponentFixture(MapViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeGeoEntity();
        c.config = { renderMode: 'point', showUnmappedIndicator: true };
      },
    });
    const comp = fixture.componentInstance;

    expect(query(fixture, '[data-testid="map-prop-sheet"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="map-render-mode-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="map-latitude-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="map-longitude-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="map-region-field-select"]')).toBeNull();

    // Coordinate options include __mj_Latitude / __mj_Longitude while excluding audit fields
    const coordValues = comp.OptionalCoordinateFieldOptions.map((o) => o.Value);
    expect(coordValues).toContain('__mj_Latitude');
    expect(coordValues).toContain('__mj_Longitude');
    expect(coordValues).not.toContain('__mj_CreatedAt');

    const emitted = capture(comp.configChange);

    comp.OnRenderModeChange('choropleth');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="map-region-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="map-metric-field-select"]')).not.toBeNull();

    comp.OnOptionalFieldChange('colorByField', 'Region');
    comp.OnOptionalFieldChange('regionField', 'State');
    comp.OnOptionalFieldChange('metricField', 'Revenue');
    comp.OnDefaultZoomChange(6);
    comp.OnClusterEnabledChange(true);

    expect(emitted).toHaveLength(6);
    expect(emitted[0].renderMode).toBe('choropleth');
    expect(emitted[0].clusterEnabled).toBe(false);
    expect(emitted[1].colorByField).toBe('Region');
    expect(emitted[2].regionField).toBe('State');
    expect(emitted[3].metricField).toBe('Revenue');
    expect(emitted[4].displayState?.ZoomLevel).toBe(6);
    expect(emitted[5].clusterEnabled).toBe(true);
    expect(emitted[5].displayState?.ClusterMarkers).toBe(true);
  });
});
