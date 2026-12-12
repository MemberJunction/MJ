import { afterEach, describe, expect, it, vi } from 'vitest';
import * as MapCore from '@memberjunction/geo-maps';

interface FakeLatLng {
  lat: number;
  lng: number;
}

interface FakeDivIcon {
  __isDivIcon: true;
  options: { className?: string; html?: string; iconSize?: [number, number]; iconAnchor?: [number, number] };
}

interface FakeMarker {
  latLng: FakeLatLng;
  options?: { icon?: FakeDivIcon };
  popupHtml?: string;
  handlers: Map<string, Array<() => void>>;
  popupOpened: boolean;
  popupClosed: boolean;
  bindPopup: (html: string) => FakeMarker;
  openPopup: () => FakeMarker;
  closePopup: () => FakeMarker;
  on: (event: string, cb: () => void) => FakeMarker;
  click: () => void;
}

interface FakeLeafletHarness {
  addedLayers: FakeMarker[];
  zoomLevel: number;
  fitBoundsCalls: Array<{ bounds: FakeLatLng[]; options?: Record<string, unknown> }>;
  zoomListeners: Set<() => void>;
  fireZoomEnd: (nextZoom: number) => void;
  globalL: Record<string, unknown>;
}

function createFakeLeaflet(initialZoom = 4): FakeLeafletHarness {
  const addedLayers: FakeMarker[] = [];
  const fitBoundsCalls: Array<{ bounds: FakeLatLng[]; options?: Record<string, unknown> }> = [];
  const zoomListeners = new Set<() => void>();
  const harness: FakeLeafletHarness = {
    addedLayers,
    zoomLevel: initialZoom,
    fitBoundsCalls,
    zoomListeners,
    fireZoomEnd: (nextZoom: number) => {
      harness.zoomLevel = nextZoom;
      for (const cb of Array.from(zoomListeners)) {
        cb();
      }
    },
    globalL: {},
  };

  const fakeMap = {
    on: vi.fn((event: string, cb: () => void) => {
      if (event === 'zoomend') {
        zoomListeners.add(cb);
      }
      return fakeMap;
    }),
    off: vi.fn((event: string, cb: () => void) => {
      if (event === 'zoomend') {
        zoomListeners.delete(cb);
      }
      return fakeMap;
    }),
    getZoom: () => harness.zoomLevel,
    getCenter: () => ({ lat: 38, lng: -95 }),
    getBounds: () => ({
      getNorth: () => 50,
      getSouth: () => 25,
      getEast: () => -70,
      getWest: () => -125,
    }),
    fitBounds: vi.fn((boundsObj: { _points: FakeLatLng[] }, options?: Record<string, unknown>) => {
      fitBoundsCalls.push({ bounds: boundsObj._points, options });
      return fakeMap;
    }),
    latLngToContainerPoint: (ll: FakeLatLng) => {
      // Scale factor doubles per zoom level so nearby coordinates separate as zoom increases
      const scale = Math.pow(2, harness.zoomLevel) * 2;
      return { x: (ll.lng + 180) * scale, y: (90 - ll.lat) * scale };
    },
    invalidateSize: vi.fn(),
    remove: vi.fn(),
  };

  harness.globalL = {
    map: vi.fn(() => fakeMap),
    control: {
      attribution: vi.fn(() => ({ addTo: vi.fn() })),
    },
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    layerGroup: vi.fn(() => ({
      addTo: vi.fn().mockReturnThis(),
      clearLayers: vi.fn(() => {
        addedLayers.length = 0;
      }),
      addLayer: vi.fn((m: FakeMarker) => {
        addedLayers.push(m);
      }),
    })),
    latLng: (lat: number, lng: number): FakeLatLng => ({ lat, lng }),
    latLngBounds: (pts: FakeLatLng[]) => ({ _points: pts }),
    divIcon: (options: FakeDivIcon['options']): FakeDivIcon => ({ __isDivIcon: true, options }),
    marker: (pos: FakeLatLng | [number, number], options?: { icon?: FakeDivIcon }): FakeMarker => {
      const latLng: FakeLatLng = Array.isArray(pos) ? { lat: pos[0], lng: pos[1] } : pos;
      const handlers = new Map<string, Array<() => void>>();
      const marker: FakeMarker = {
        latLng,
        options,
        handlers,
        popupOpened: false,
        popupClosed: false,
        bindPopup(html: string) {
          this.popupHtml = html;
          return this;
        },
        openPopup() {
          this.popupOpened = true;
          return this;
        },
        closePopup() {
          this.popupClosed = true;
          return this;
        },
        on(event: string, cb: () => void) {
          const list = handlers.get(event) ?? [];
          list.push(cb);
          handlers.set(event, list);
          return this;
        },
        click() {
          for (const cb of handlers.get('click') ?? []) {
            cb();
          }
        },
      };
      return marker;
    },
  };

  return harness;
}

describe('MapCore built-in zoom-aware clustering (@memberjunction/geo-maps)', () => {
  const prevL = (globalThis as Record<string, unknown>)['L'];

  afterEach(() => {
    if (prevL === undefined) {
      delete (globalThis as Record<string, unknown>)['L'];
    } else {
      (globalThis as Record<string, unknown>)['L'] = prevL;
    }
  });

  it('clusters nearby points into numbered divIcon badges when clusterMarkers=true without L.markerClusterGroup, and splits on zoomend', () => {
    const harness = createFakeLeaflet(2); // low zoom -> scale = 8 px/deg -> NYC points ~8px apart (< 56px)
    (globalThis as Record<string, unknown>)['L'] = harness.globalL;

    const container = document.createElement('div');
    const engine = MapCore.createEngine({
      container,
      clusterMarkers: true,
    });

    const records: Record<string, unknown>[] = [
      { ID: '1', Name: 'NYC HQ', __mj_Latitude: 40.71, __mj_Longitude: -74.00 },
      { ID: '2', Name: 'Brooklyn', __mj_Latitude: 40.68, __mj_Longitude: -73.95 },
      { ID: '3', Name: 'Newark', __mj_Latitude: 40.74, __mj_Longitude: -74.17 },
      { ID: '4', Name: 'Tokyo', __mj_Latitude: 35.68, __mj_Longitude: 139.69 },
    ];

    engine.render(records, 'point');

    // Total mapped count still reflects all 4 records
    expect(engine.getStats().markerCount).toBe(4);
    // Built-in clustering merged the 3 NYC-area records into 1 numbered cluster badge + 1 singleton Tokyo pin
    expect(harness.addedLayers).toHaveLength(2);
    const clusterBadge = harness.addedLayers.find((m) => m.options?.icon?.__isDivIcon);
    const singlePin = harness.addedLayers.find((m) => !m.options?.icon?.__isDivIcon);
    expect(clusterBadge).toBeDefined();
    expect(clusterBadge?.options?.icon?.options.html).toContain('>3<');
    expect(clusterBadge?.options?.icon?.options.className).toContain('mj-map-cluster-icon--sm');
    expect(singlePin).toBeDefined();
    expect(harness.zoomListeners.size).toBe(1);

    // Clicking the multi-record cluster zooms into its bounds (fitBounds called with the 3 NYC coords)
    const fitCountBeforeClick = harness.fitBoundsCalls.length;
    clusterBadge!.click();
    expect(harness.fitBoundsCalls.length).toBe(fitCountBeforeClick + 1);
    expect(harness.fitBoundsCalls[harness.fitBoundsCalls.length - 1].bounds).toHaveLength(3);

    // Zooming in deep (zoom 10 -> scale 2048 px/deg -> NYC points > 100px apart) splits cluster cleanly on zoomend
    const fitCountBeforeZoom = harness.fitBoundsCalls.length;
    harness.fireZoomEnd(10);
    expect(harness.addedLayers).toHaveLength(4);
    expect(harness.addedLayers.every((m) => !m.options?.icon?.__isDivIcon)).toBe(true);
    // Re-clustering on zoomend must NOT reset viewport bounds
    expect(harness.fitBoundsCalls.length).toBe(fitCountBeforeZoom);

    engine.destroy();
    expect(harness.zoomListeners.size).toBe(0);
  });

  it('opens the multi-record cluster popup when all clustered points share identical coordinates', () => {
    const harness = createFakeLeaflet(3);
    (globalThis as Record<string, unknown>)['L'] = harness.globalL;

    const engine = MapCore.createEngine({
      container: document.createElement('div'),
      clusterMarkers: true,
    });

    engine.render(
      [
        { ID: '1', Name: 'Suite 100', __mj_Latitude: 41.88, __mj_Longitude: -87.63 },
        { ID: '2', Name: 'Suite 200', __mj_Latitude: 41.88, __mj_Longitude: -87.63 },
      ],
      'point',
    );

    expect(harness.addedLayers).toHaveLength(1);
    const clusterBadge = harness.addedLayers[0];
    expect(clusterBadge.options?.icon?.options.html).toContain('>2<');
    expect(clusterBadge.popupHtml).toContain('Suite 100');
    expect(clusterBadge.popupHtml).toContain('Suite 200');

    const fitCountBeforeClick = harness.fitBoundsCalls.length;
    clusterBadge.click();
    expect(harness.fitBoundsCalls.length).toBe(fitCountBeforeClick);
    expect(clusterBadge.popupOpened).toBe(true);

    engine.destroy();
  });

  it('renders individual markers when clusterMarkers=false and switches live via setClusterMarkers() without resetting viewport bounds', () => {
    const harness = createFakeLeaflet(2);
    (globalThis as Record<string, unknown>)['L'] = harness.globalL;

    const engine = MapCore.createEngine({
      container: document.createElement('div'),
      clusterMarkers: false,
    });

    const records: Record<string, unknown>[] = [
      { ID: '1', Name: 'Boston', __mj_Latitude: 42.36, __mj_Longitude: -71.06 },
      { ID: '2', Name: 'Cambridge', __mj_Latitude: 42.37, __mj_Longitude: -71.11 },
      { ID: '3', Name: 'Somerville', __mj_Latitude: 42.39, __mj_Longitude: -71.10 },
    ];

    engine.render(records, 'point');
    expect(harness.addedLayers).toHaveLength(3);
    expect(harness.addedLayers.every((m) => !m.options?.icon?.__isDivIcon)).toBe(true);
    expect(harness.zoomListeners.size).toBe(0);

    const fitCountAfterInitial = harness.fitBoundsCalls.length;

    // Toggle Points -> Cluster live: clusters all 3 into 1 numbered badge WITHOUT calling fitBounds
    engine.setClusterMarkers(true);
    expect(harness.addedLayers).toHaveLength(1);
    expect(harness.addedLayers[0].options?.icon?.options.html).toContain('>3<');
    expect(harness.fitBoundsCalls.length).toBe(fitCountAfterInitial);
    expect(harness.zoomListeners.size).toBe(1);

    // Toggle Cluster -> Points live: restores 3 individual markers WITHOUT calling fitBounds & detaches zoomend
    engine.setClusterMarkers(false);
    expect(harness.addedLayers).toHaveLength(3);
    expect(harness.addedLayers.every((m) => !m.options?.icon?.__isDivIcon)).toBe(true);
    expect(harness.fitBoundsCalls.length).toBe(fitCountAfterInitial);
    expect(harness.zoomListeners.size).toBe(0);

    engine.destroy();
  });
});
