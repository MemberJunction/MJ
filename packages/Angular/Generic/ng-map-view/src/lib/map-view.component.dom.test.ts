import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import * as MapCore from '@memberjunction/geo-maps';
import { MapComponent } from '@memberjunction/ng-map';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import { MapViewComponent } from './map-view.component';
import { MapRenderMode } from './map-view.types';

interface FieldLike {
  Name: string;
  ExtendedType?: string;
}
function makeEntity(fields: FieldLike[]): unknown {
  return { Fields: fields, Name: 'Test Entities', PrimaryKeys: [{ Name: 'ID' }] };
}

function render(inputs: Record<string, unknown>) {
  return renderComponentFixture(MapViewComponent, {
    imports: [CommonModule, SharedGenericModule, MapComponent],
    declarations: [MapViewComponent],
    inputs,
  });
}

describe('MapViewComponent (L2A wrapper over L1A ng-map)', () => {
  describe('mode buttons', () => {
    it('always renders Points, Regions, and Heat Map buttons', () => {
      const fixture = render({ Entity: makeEntity([]) });
      const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toEqual(['Points', 'Regions', 'Heat Map']);
    });

    it('hides the Boundary button when the entity has no boundary field', () => {
      const fixture = render({ Entity: makeEntity([{ Name: 'Name' }]) });
      const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).not.toContain('Boundary');
    });

    it('shows the Boundary button when the entity has a BoundaryGeoJSON field', () => {
      const fixture = render({ Entity: makeEntity([{ Name: 'BoundaryGeoJSON' }]) });
      const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toContain('Boundary');
    });

    it('honors a custom BoundaryField name for the Boundary button gate', () => {
      const fixture = render({
        Entity: makeEntity([{ Name: 'CustomShape' }]),
        BoundaryField: 'CustomShape',
      });
      const labels = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toContain('Boundary');
    });
  });

  describe('active state and switching', () => {
    it('marks the Points button active when RenderMode is point', () => {
      const fixture = render({ Entity: makeEntity([]), RenderMode: 'point' as MapRenderMode });
      const buttons = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn');
      expect(buttons.find((b) => b.textContent?.includes('Points'))!.classList.contains('active')).toBe(true);
      expect(buttons.find((b) => b.textContent?.includes('Heat Map'))!.classList.contains('active')).toBe(false);
    });

    it('emits RenderModeChange and updates active class on click', () => {
      const fixture = render({ Entity: makeEntity([]), RenderMode: 'point' as MapRenderMode });
      const emitted = capture(fixture.componentInstance.RenderModeChange);

      const heatmapBtn = queryAll(fixture, '.mj-map-mode-buttons .mj-map-mode-btn').find((b) =>
        b.textContent?.includes('Heat Map'),
      )!;
      (heatmapBtn as HTMLButtonElement).click();
      fixture.detectChanges();

      expect(emitted).toEqual(['heatmap']);
      expect(heatmapBtn.classList.contains('active')).toBe(true);
    });

    it('snaps a saved boundary mode back to point when no boundary field exists', () => {
      const captured: MapRenderMode[] = [];
      renderComponentFixture(MapViewComponent, {
        imports: [CommonModule, SharedGenericModule, MapComponent],
        declarations: [MapViewComponent],
        inputs: { Entity: makeEntity([]), RenderMode: 'boundary' as MapRenderMode },
        setup: (instance) => {
          instance.RenderModeChange.subscribe((m) => captured.push(m));
        },
      });
      expect(captured).toEqual(['point']);
    });
  });

  describe('marker count, truncation, and loading slot', () => {
    it('renders singular and plural marker count', () => {
      const fixture = render({ Entity: makeEntity([]) });
      fixture.componentInstance.MarkerCount = 1;
      fixture.detectChanges();
      expect(text(fixture, '.mj-map-info')).toContain('1 location mapped');

      fixture.componentInstance.MarkerCount = 3;
      fixture.detectChanges();
      expect(text(fixture, '.mj-map-info')).toContain('3 locations mapped');
    });

    it('shows truncation indicator when TotalRecordCount exceeds Records length', () => {
      const fixture = render({
        Entity: makeEntity([]),
        Records: [{ ID: '1' }, { ID: '2' }],
        TotalRecordCount: 10,
      });
      expect(query(fixture, '.mj-map-truncated')?.textContent).toContain('Showing 2 of 10');
    });

    it('projects <mj-loading> into InnerMap LoadingTemplate', () => {
      const fixture = render({ Entity: makeEntity([]) });
      expect(fixture.componentInstance.IsLoading).toBe(true);
      expect(query(fixture, '.mj-map-loading mj-loading')).not.toBeNull();
    });
  });

  describe('viewport projection and clustering delegation to InnerMap', () => {
    it('returns null gracefully when InnerMap engine is not mounted', () => {
      const fixture = render({ Entity: makeEntity([]) });
      expect(fixture.componentInstance.ContainerPointToLatLng(10, 20)).toBeNull();
      expect(
        fixture.componentInstance.PixelRectToGeoBounds({ MinX: 0, MinY: 0, MaxX: 100, MaxY: 100 }),
      ).toBeNull();
    });

    it('delegates PixelRectToGeoBounds through InnerMap Leaflet map', () => {
      const fixture = render({ Entity: makeEntity([]) });
      const inner = fixture.componentInstance.InnerMap as unknown as {
        engine: {
          destroy: () => void;
          getMap: () => {
            containerPointToLatLng: (pt: [number, number] | { x: number; y: number }) => { lat: number; lng: number };
          };
        };
      };
      inner.engine = {
        destroy: () => undefined,
        getMap: () => ({
          containerPointToLatLng: (pt) => {
            const x = Array.isArray(pt) ? pt[0] : pt.x;
            const y = Array.isArray(pt) ? pt[1] : pt.y;
            return { lat: 55 - y * 0.05, lng: -5 + x * 0.1 };
          },
        }),
      };

      expect(
        fixture.componentInstance.PixelRectToGeoBounds({ MinX: 50, MinY: 100, MaxX: 150, MaxY: 200 }),
      ).toEqual({ North: 50, South: 45, West: 0, East: 10 });
    });

    it('forwards DisplayState.ClusterMarkers to InnerMap and preserves it in DisplayStateChange', () => {
      let capturedConfig: MapCore.MapConfig | null = null;
      const createSpy = vi.spyOn(MapCore, 'createEngine').mockImplementation((cfg) => {
        capturedConfig = cfg;
        return {
          render: vi.fn(),
          setRenderMode: vi.fn(),
          setClusterMarkers: vi.fn(),
          invalidateSize: vi.fn(),
          destroy: vi.fn(),
          getStats: () => ({ markerCount: 0 }),
          getMap: () => null,
        };
      });

      try {
        const fixture = render({
          Entity: makeEntity([]),
          RenderMode: 'point' as MapRenderMode,
          DisplayState: { ClusterMarkers: false, ZoomLevel: 5, CenterLat: 39, CenterLng: -98 },
        });
        const emittedStates = capture(fixture.componentInstance.DisplayStateChange);
        (fixture.componentInstance.InnerMap as unknown as { initializeMap: () => void }).initializeMap();

        expect(capturedConfig).not.toBeNull();
        expect(capturedConfig!.clusterMarkers).toBe(false);

        capturedConfig!.onMoveEnd?.({ zoom: 6, centerLat: 40, centerLng: -97 });
        expect(emittedStates).toHaveLength(1);
        expect(emittedStates[0].ClusterMarkers).toBe(false);

        fixture.componentInstance.DisplayState = { ClusterMarkers: true };
        fixture.detectChanges();
        capturedConfig!.onMoveEnd?.({ zoom: 7, centerLat: 41, centerLng: -96 });
        expect(emittedStates).toHaveLength(2);
        expect(emittedStates[1].ClusterMarkers).toBe(true);
      } finally {
        createSpy.mockRestore();
      }
    });
  });
});
