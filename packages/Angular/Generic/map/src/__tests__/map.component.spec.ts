import { describe, it, expect, vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as MapCore from '@memberjunction/geo-maps';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { MapComponent } from '../lib/map.component';
import {
  BeforeMarkerSelectEventArgs,
  BeforeRenderModeChangeEventArgs,
} from '../lib/map.events';

function render(inputs: Record<string, unknown> = {}) {
  return renderComponentFixture(MapComponent, {
    imports: [MapComponent],
    inputs,
  });
}

describe('MapComponent (L1A standalone)', () => {
  it('supports cancelable BeforeRenderModeChange', () => {
    const fixture = render({ RenderMode: 'point' });
    const comp = fixture.componentInstance;
    let sawEvent = false;
    comp.BeforeRenderModeChange.subscribe((args: BeforeRenderModeChangeEventArgs<MapComponent>) => {
      sawEvent = true;
      args.Cancel = true;
      args.CancelReason = 'locked';
    });

    const changed = comp.SetRenderMode('heatmap');
    expect(sawEvent).toBe(true);
    expect(changed).toBe(false);
    expect(comp.RenderMode).toBe('point');
  });

  it('supports cancelable BeforeMarkerSelect and AfterMarkerSelect', () => {
    const fixture = render({
      Records: [{ ID: 'a', Name: 'Alpha', latitude: 40, longitude: -74 }],
    });
    const comp = fixture.componentInstance;
    const afterIds: string[] = [];
    comp.AfterMarkerSelect.subscribe((e) => afterIds.push(e.RecordID));

    expect(comp.SelectMarker('a')).toBe(true);
    expect(afterIds).toEqual(['a']);

    comp.BeforeMarkerSelect.subscribe((e: BeforeMarkerSelectEventArgs<MapComponent>) => {
      e.Cancel = true;
    });
    expect(comp.SelectMarker('a')).toBe(false);
    expect(afterIds).toEqual(['a']);
  });

  it('toggles accessible data table alternative and handles keyboard zoom/reset', () => {
    const fixture = render({
      Records: [{ ID: '1', Name: 'HQ', latitude: 37.7, longitude: -122.4 }],
      ZoomLevel: 4,
    });
    const comp = fixture.componentInstance;
    expect(query(fixture, 'table.mj-map-data-table')).not.toBeNull();
    expect(comp.ShowAccessibleTable).toBe(false);

    comp.ToggleAccessibleTable();
    fixture.detectChanges();
    expect(comp.ShowAccessibleTable).toBe(true);

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: '+' }));
    expect(comp.ZoomLevel).toBe(5);
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: '-' }));
    expect(comp.ZoomLevel).toBe(4);
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: '0' }));
    expect(comp.ZoomLevel).toBe(2);
  });

  it('renders ARIA toolbar controls and exposes boundary button only when HasBoundaryField is true', () => {
    const fixture = render({ HasBoundaryField: false });
    const toolbar = query(fixture, '[role="toolbar"]');
    expect(toolbar).not.toBeNull();
    const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Points', 'Regions', 'Heat Map']);
  });

  it('forwards cluster state to MapCore.createEngine without leaking MJ dependencies', () => {
    let captured: MapCore.MapConfig | null = null;
    const spy = vi.spyOn(MapCore, 'createEngine').mockImplementation((cfg) => {
      captured = cfg;
      return {
        render: vi.fn(),
        setRenderMode: vi.fn(),
        setClusterMarkers: vi.fn(),
        invalidateSize: vi.fn(),
        destroy: vi.fn(),
        getStats: () => ({ markerCount: 1 }),
        getMap: () => null,
      };
    });
    try {
      const fixture = render({ ClusterMarkers: true, ZoomLevel: 6, CenterLat: 39, CenterLng: -98 });
      (fixture.componentInstance as unknown as { initializeMap: () => void }).initializeMap();
      expect(captured).not.toBeNull();
      expect(captured!.clusterMarkers).toBe(true);
      expect(captured!.zoom).toBe(6);
    } finally {
      spy.mockRestore();
    }
  });

  it('rebuilds accessible rows when [Records] is bound before custom fields and resolvers (F-5)', () => {
    @Component({
      standalone: true,
      imports: [MapComponent],
      template: `
        <mj-map
          [Records]="records"
          [LatitudeField]="latField"
          [LongitudeField]="lngField"
          [GetRecordId]="getId"
          [GetRecordName]="getName">
        </mj-map>
      `,
    })
    class HostComponent {
      records: Record<string, unknown>[] = [
        { AccountKey: 'acct-1', CompanyName: 'Acme Corp', Lat: 37.7749, Lng: -122.4194 },
        { AccountKey: 'acct-2', CompanyName: 'Beta LLC', Lat: 40.7128, Lng: -74.006 },
      ];
      latField = 'Lat';
      lngField = 'Lng';
      getId = (r: Record<string, unknown>) => String(r['AccountKey'] ?? '');
      getName = (r: Record<string, unknown>) => String(r['CompanyName'] ?? '');
    }

    TestBed.configureTestingModule({ imports: [HostComponent] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    const mapComp = fixture.debugElement.children[0].componentInstance as MapComponent;
    expect(mapComp.AccessibleRows.map((r) => ({ id: r.RecordID, name: r.Name, lat: r.Latitude, lng: r.Longitude }))).toEqual([
      { id: 'acct-1', name: 'Acme Corp', lat: 37.7749, lng: -122.4194 },
      { id: 'acct-2', name: 'Beta LLC', lat: 40.7128, lng: -74.006 },
    ]);

    const emitted: Array<{ id: string; lat: number; lng: number }> = [];
    mapComp.AfterMarkerSelect.subscribe((e) => emitted.push({ id: e.RecordID, lat: e.Latitude, lng: e.Longitude }));
    expect(mapComp.SelectMarker('acct-1')).toBe(true);
    expect(emitted).toEqual([{ id: 'acct-1', lat: 37.7749, lng: -122.4194 }]);

    // Updating field/resolver inputs after mount also rebuilds rows
    fixture.componentInstance.latField = 'AltLat';
    fixture.componentInstance.records[0]['AltLat'] = 51.5074;
    fixture.detectChanges();
    expect(mapComp.AccessibleRows[0].Latitude).toBe(51.5074);
  });
});
