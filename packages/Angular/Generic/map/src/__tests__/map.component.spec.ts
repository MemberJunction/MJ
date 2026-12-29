import { describe, it, expect } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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

describe('MapComponent (L1A pure containment over MJMapController)', () => {
  it('mounts MJMapController inside .mj-ng-l1-host and cleans up on destroy', () => {
    const fixture = render({
      Records: [
        { ID: 'a', Name: 'Alpha', latitude: 40.71, longitude: -74.0 },
        { ID: 'b', Name: 'Beta', latitude: 37.77, longitude: -122.42 },
      ],
    });
    const comp = fixture.componentInstance;
    expect(comp.Controller).not.toBeNull();
    expect(comp.Controller!.IsMounted).toBe(true);
    expect(query(fixture, '.mj-ng-l1-host [data-mj-map="true"]')).not.toBeNull();
    expect(queryAll(fixture, '[data-pin-key]').length).toBe(2);

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('supports cancelable BeforeRenderModeChange and delegates mode switches to MJMapController', () => {
    const fixture = render({
      Records: [{ ID: 'a', Name: 'Alpha', latitude: 40, longitude: -74 }],
      RenderMode: 'point',
    });
    const comp = fixture.componentInstance;
    let sawEvent = false;
    const sub = comp.BeforeRenderModeChange.subscribe((args: BeforeRenderModeChangeEventArgs<MapComponent>) => {
      sawEvent = true;
      args.Cancel = true;
      args.CancelReason = 'locked';
    });

    expect(comp.SetRenderMode('heatmap')).toBe(false);
    expect(sawEvent).toBe(true);
    expect(comp.RenderMode).toBe('point');

    sub.unsubscribe();
    expect(comp.SetRenderMode('heatmap')).toBe(true);
    expect(comp.RenderMode).toBe('heatmap');
    expect(comp.Controller?.RenderMode).toBe('heatmap');
  });

  it('bridges synchronous cancelable BeforeMarkerSelect and AfterMarkerSelect through MJMapController.SelectPin', () => {
    const fixture = render({
      Records: [{ ID: 'a', Name: 'Alpha', latitude: 40, longitude: -74 }],
    });
    const comp = fixture.componentInstance;
    const afterIds: string[] = [];
    comp.AfterMarkerSelect.subscribe((e) => afterIds.push(e.RecordID));

    expect(comp.SelectMarker('a')).toBe(true);
    expect(afterIds).toEqual(['a']);
    expect(comp.SelectedRecordID).toBe('a');

    comp.BeforeMarkerSelect.subscribe((e: BeforeMarkerSelectEventArgs<MapComponent>) => {
      e.Cancel = true;
      e.CancelReason = 'blocked';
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
    expect(query(fixture, '[data-mj-map-sr-host] table')).not.toBeNull();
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

  it('renders L1 ARIA toolbar controls with Points, Regions, and Heat Map buttons', () => {
    const fixture = render({
      Records: [{ ID: '1', Name: 'HQ', latitude: 37.7, longitude: -122.4 }],
    });
    const toolbar = query(fixture, '[role="toolbar"]');
    expect(toolbar).not.toBeNull();
    const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Points', 'Regions', 'Heat Map']);
  });

  it('rebuilds accessible rows and updates L1 pins when custom fields and resolvers change (F-5)', () => {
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

    fixture.componentInstance.latField = 'AltLat';
    fixture.componentInstance.records[0]['AltLat'] = 51.5074;
    fixture.detectChanges();
    expect(mapComp.AccessibleRows[0].Latitude).toBe(51.5074);
  });

  it('projects EmptyTemplate into MJMapController RenderEmpty slot via ViewContainerRef', () => {
    @Component({
      standalone: true,
      imports: [MapComponent],
      template: `
        <mj-map [Records]="[]" [EmptyTemplate]="customEmpty"></mj-map>
        <ng-template #customEmpty><div class="custom-map-empty">No locations available</div></ng-template>
      `,
    })
    class HostWithSlotComponent {}

    TestBed.configureTestingModule({ imports: [HostWithSlotComponent] });
    const fixture = TestBed.createComponent(HostWithSlotComponent);
    fixture.detectChanges();

    const emptyEl = fixture.nativeElement.querySelector('.custom-map-empty') as HTMLElement | null;
    expect(emptyEl?.textContent).toContain('No locations available');
  });
});
