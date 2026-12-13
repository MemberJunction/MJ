import { describe, it, expect, vi } from 'vitest';
import { SimpleChange } from '@angular/core';
import { CommonModule } from '@angular/common';
import * as MapCore from '@memberjunction/geo-maps';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import { MapViewComponent } from './map-view.component';
import { MapDisplayState, MapRenderMode } from './map-view.types';

/**
 * DOM tests for the MapViewComponent toolbar / info surface.
 *
 * The Leaflet map engine is initialized lazily via an IntersectionObserver that only
 * fires when the container becomes visible (with real dimensions). Under jsdom the
 * observer never reports an intersection, so `engine` stays null, `IsLoading` stays
 * true, and no Leaflet/`L`-global code runs. That makes the toolbar (mode buttons,
 * `[class.active]`, marker count, truncation indicator, loading state) the component's
 * fully media-free, deterministically testable surface.
 *
 * The actual map rendering (markers, tiles, clustering) requires real DOM dimensions
 * and the global Leaflet runtime — that is live-tested, never faked here (see
 * guides/ANGULAR_TESTING_GUIDE.md §7).
 */

// Minimal EntityInfo-shaped stub: the template + getters only read `.Fields`.
interface FieldLike {
  Name: string;
  ExtendedType?: string;
}
function makeEntity(fields: FieldLike[]): unknown {
  return { Fields: fields };
}

function render(inputs: Record<string, unknown>) {
  return renderComponentFixture(MapViewComponent, {
    imports: [CommonModule, SharedGenericModule],
    declarations: [MapViewComponent],
    inputs,
  });
}

describe('MapViewComponent (DOM)', () => {
  describe('mode buttons', () => {
    it('always renders Points, Regions, and Heat Map buttons', () => {
      const fixture = render({ Entity: makeEntity([]) });
      const labels = queryAll(fixture, '.mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toEqual(['Points', 'Regions', 'Heat Map']);
    });

    it('hides the Boundary button when the entity has no boundary field', () => {
      const fixture = render({ Entity: makeEntity([{ Name: 'Name' }]) });
      const labels = queryAll(fixture, '.mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).not.toContain('Boundary');
    });

    it('shows the Boundary button when the entity has a BoundaryGeoJSON field', () => {
      const fixture = render({ Entity: makeEntity([{ Name: 'BoundaryGeoJSON' }]) });
      const labels = queryAll(fixture, '.mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toContain('Boundary');
    });

    it('honors a custom BoundaryField name for the Boundary button gate', () => {
      const fixture = render({
        Entity: makeEntity([{ Name: 'CustomShape' }]),
        BoundaryField: 'CustomShape',
      });
      const labels = queryAll(fixture, '.mj-map-mode-btn').map((b) => b.textContent?.trim());
      expect(labels).toContain('Boundary');
    });
  });

  describe('active state', () => {
    it('marks the Points button active when RenderMode is point', () => {
      const fixture = render({ Entity: makeEntity([]), RenderMode: 'point' as MapRenderMode });
      const buttons = queryAll(fixture, '.mj-map-mode-btn');
      const points = buttons.find((b) => b.textContent?.includes('Points'))!;
      const heatmap = buttons.find((b) => b.textContent?.includes('Heat Map'))!;
      expect(points.classList.contains('active')).toBe(true);
      expect(heatmap.classList.contains('active')).toBe(false);
    });

    it('marks the Heat Map button active when RenderMode is heatmap', () => {
      const fixture = render({ Entity: makeEntity([]), RenderMode: 'heatmap' as MapRenderMode });
      const buttons = queryAll(fixture, '.mj-map-mode-btn');
      const heatmap = buttons.find((b) => b.textContent?.includes('Heat Map'))!;
      expect(heatmap.classList.contains('active')).toBe(true);
    });
  });

  describe('mode switching via click', () => {
    it('emits RenderModeChange and updates the active class when a mode button is clicked', () => {
      const fixture = render({ Entity: makeEntity([]), RenderMode: 'point' as MapRenderMode });
      const emitted = capture(fixture.componentInstance.RenderModeChange);

      const heatmapBtn = queryAll(fixture, '.mj-map-mode-btn').find((b) => b.textContent?.includes('Heat Map'))!;
      (heatmapBtn as HTMLButtonElement).click();
      fixture.detectChanges();

      expect(emitted).toEqual(['heatmap']);
      expect(heatmapBtn.classList.contains('active')).toBe(true);
      const pointsBtn = queryAll(fixture, '.mj-map-mode-btn').find((b) => b.textContent?.includes('Points'))!;
      expect(pointsBtn.classList.contains('active')).toBe(false);
    });
  });

  describe('ngOnInit boundary fallback', () => {
    it('snaps a saved boundary mode back to point and emits when no boundary field exists', () => {
      // capture must be wired before the first detectChanges (ngOnInit) — use setup.
      const captured: MapRenderMode[] = [];
      const fixture = renderComponentFixture(MapViewComponent, {
        imports: [CommonModule, SharedGenericModule],
        declarations: [MapViewComponent],
        inputs: { Entity: makeEntity([]), RenderMode: 'boundary' as MapRenderMode },
        setup: (instance) => {
          instance.RenderModeChange.subscribe((m) => captured.push(m));
        },
      });
      fixture.detectChanges();
      expect(captured).toEqual(['point']);
      expect(fixture.componentInstance.RenderMode).toBe('point');
    });
  });

  describe('marker count info', () => {
    it('renders the singular "location" form when one marker is mapped', () => {
      // Set the non-input state in `setup` (before the single detectChanges) to stay NG0100-safe.
      const fixture = renderComponentFixture(MapViewComponent, {
        imports: [CommonModule, SharedGenericModule],
        declarations: [MapViewComponent],
        inputs: { Entity: makeEntity([]) },
        setup: (instance) => {
          instance.MarkerCount = 1;
        },
      });
      expect(text(fixture, '.mj-map-info')).toContain('1 location mapped');
    });

    it('renders the plural "locations" form for a non-one count', () => {
      const fixture = renderComponentFixture(MapViewComponent, {
        imports: [CommonModule, SharedGenericModule],
        declarations: [MapViewComponent],
        inputs: { Entity: makeEntity([]) },
        setup: (instance) => {
          instance.MarkerCount = 3;
        },
      });
      expect(text(fixture, '.mj-map-info')).toContain('3 locations mapped');
    });
  });

  describe('truncation indicator', () => {
    it('is hidden when all records are displayed', () => {
      const fixture = render({
        Entity: makeEntity([]),
        Records: [{ ID: '1' }, { ID: '2' }],
        TotalRecordCount: 2,
      });
      expect(query(fixture, '.mj-map-truncated')).toBeNull();
    });

    it('shows the truncation text when more records exist than are loaded', () => {
      const fixture = render({
        Entity: makeEntity([]),
        Records: [{ ID: '1' }, { ID: '2' }],
        TotalRecordCount: 10,
      });
      const truncated = query(fixture, '.mj-map-truncated');
      expect(truncated).not.toBeNull();
      expect(truncated!.textContent).toContain('Showing 2 of 10');
    });
  });

  describe('loading state', () => {
    it('shows the loading indicator while the map engine has not initialized', () => {
      const fixture = render({ Entity: makeEntity([]) });
      // jsdom never fires the IntersectionObserver, so IsLoading stays true.
      expect(fixture.componentInstance.IsLoading).toBe(true);
      expect(query(fixture, '.mj-map-loading mj-loading')).not.toBeNull();
    });

    it('hides the loading indicator once IsLoading is false', () => {
      // Set IsLoading in `setup` (before the single detectChanges) to stay NG0100-safe.
      const fixture = renderComponentFixture(MapViewComponent, {
        imports: [CommonModule, SharedGenericModule],
        declarations: [MapViewComponent],
        inputs: { Entity: makeEntity([]) },
        setup: (instance) => {
          instance.IsLoading = false;
        },
      });
      expect(query(fixture, '.mj-map-loading')).toBeNull();
    });
  });

  describe('viewport pixel-to-latlng projection (P1 #13)', () => {
    it('returns null gracefully when the Leaflet engine is not mounted', () => {
      const fixture = render({ Entity: makeEntity([]) });
      expect(fixture.componentInstance.ContainerPointToLatLng(10, 20)).toBeNull();
      expect(
        fixture.componentInstance.PixelRectToGeoBounds({ MinX: 0, MinY: 0, MaxX: 100, MaxY: 100 }),
      ).toBeNull();
    });

    it('projects pixel rects through the live Leaflet map containerPointToLatLng API', () => {
      const fixture = render({ Entity: makeEntity([]) });
      const comp = fixture.componentInstance as unknown as {
        engine: {
          destroy: () => void;
          getMap: () => {
            containerPointToLatLng: (pt: [number, number] | { x: number; y: number }) => { lat: number; lng: number };
          };
        };
      };
      // Simulate a panned/zoomed viewport centered around Europe
      comp.engine = {
        destroy: () => undefined,
        getMap: () => ({
          containerPointToLatLng: (pt) => {
            const x = Array.isArray(pt) ? pt[0] : pt.x;
            const y = Array.isArray(pt) ? pt[1] : pt.y;
            return { lat: 55 - y * 0.05, lng: -5 + x * 0.1 };
          },
        }),
      };

      const bounds = fixture.componentInstance.PixelRectToGeoBounds({
        MinX: 50,
        MinY: 100,
        MaxX: 150,
        MaxY: 200,
      });
      expect(bounds).toEqual({
        North: 50,
        South: 45,
        West: 0,
        East: 10,
      });
    });
  });

  describe('Points vs Cluster DisplayState synchronization', () => {
    it('calls engine.setClusterMarkers() when DisplayState.ClusterMarkers changes without full re-init', () => {
      const fixture = render({
        Entity: makeEntity([]),
        RenderMode: 'point' as MapRenderMode,
        DisplayState: { ClusterMarkers: false },
      });
      const setClusterMarkers = vi.fn();
      const comp = fixture.componentInstance as unknown as {
        engine: {
          setClusterMarkers: (enabled: boolean) => void;
          getStats: () => { markerCount: number };
          destroy: () => void;
        };
      };
      comp.engine = {
        setClusterMarkers,
        getStats: () => ({ markerCount: 12 }),
        destroy: () => undefined,
      };

      const prevState: Partial<MapDisplayState> = { ClusterMarkers: false };
      const nextState: Partial<MapDisplayState> = { ClusterMarkers: true };
      fixture.componentInstance.DisplayState = nextState;
      fixture.componentInstance.ngOnChanges({
        DisplayState: new SimpleChange(prevState, nextState, false),
      });

      expect(setClusterMarkers).toHaveBeenCalledTimes(1);
      expect(setClusterMarkers).toHaveBeenCalledWith(true);
      expect(fixture.componentInstance.MarkerCount).toBe(12);

      // Flipping back to Points calls setClusterMarkers(false)
      const pointsState: Partial<MapDisplayState> = { ClusterMarkers: false };
      fixture.componentInstance.DisplayState = pointsState;
      fixture.componentInstance.ngOnChanges({
        DisplayState: new SimpleChange(nextState, pointsState, false),
      });
      expect(setClusterMarkers).toHaveBeenCalledTimes(2);
      expect(setClusterMarkers).toHaveBeenLastCalledWith(false);
    });

    it('passes initial DisplayState.ClusterMarkers into MapCore.createEngine and preserves it in onMoveEnd', () => {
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
        (fixture.componentInstance as unknown as { initializeMap: () => void }).initializeMap();

        expect(capturedConfig).not.toBeNull();
        expect(capturedConfig!.clusterMarkers).toBe(false);

        // Moving the map in Points mode MUST emit ClusterMarkers: false (NOT hardcoded true)
        capturedConfig!.onMoveEnd?.({ zoom: 6, centerLat: 40, centerLng: -97 });
        expect(emittedStates).toHaveLength(1);
        expect(emittedStates[0].ClusterMarkers).toBe(false);

        // Switching DisplayState to Cluster mode causes subsequent moveEnd to emit ClusterMarkers: true
        fixture.componentInstance.DisplayState = { ClusterMarkers: true };
        capturedConfig!.onMoveEnd?.({ zoom: 7, centerLat: 41, centerLng: -96 });
        expect(emittedStates).toHaveLength(2);
        expect(emittedStates[1].ClusterMarkers).toBe(true);
      } finally {
        createSpy.mockRestore();
      }
    });
  });
});
