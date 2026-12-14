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

  it('assigns heatmap members to the earliest matching seed, even after the average moves', () => {
    const point = (lat: number, lng: number) => ({ lat, lng, record: { lat, lng } });
    const prefix = Array.from({ length: 300 }, (_, i) => point(i * 5, 100));
    // The later seed appears first in grid search. The shared point is
    // within the inclusive square of both seeds, outside a radius-two circle.
    const points = [point(2, 0), point(-2, 0), point(0, 2), point(4, -2), point(4.5, 0)];
    for (const initial of [[], prefix]) {
      const result = MapCore.spatialCluster([...initial, ...points], 2).slice(initial.length);
      expect(result).toEqual([
        { centerLat: 2, centerLng: 0, records: [points[0].record, points[2].record, points[3].record] },
        { centerLat: -2, centerLng: 0, records: [points[1].record] },
        { centerLat: 4.5, centerLng: 0, records: [points[4].record] },
      ]);
      expect(result[0].records[2]).toBe(points[3].record);
    }
  });

  it('replays every occurrence of a shared record once per matching group without projection', () => {
    const shared = { id: 1 };
    const point = (lat: number, record: { id: number }) => ({ lat, lng: 0, latLng: { lat, lng: 0 }, record });
    const points = [point(0, shared), point(40, shared), point(1, { id: 1 }), point(2, shared)];
    const groups = MapCore.clusterPointsByPixel(null, points);
    expect(groups).toHaveLength(2);
    expect(groups[0].records).toEqual([shared, points[2].record, shared]);
    expect(groups[0].points).toEqual(points);
    expect(groups[1].records).toEqual([shared]);
    expect(groups[1].points).toEqual([points[0], points[1], points[3]]);
    expect(groups[1].points[0]).toBe(points[0]);
  });

  it('retains inclusive ties, point order and a moving center across pixel bucket boundaries', () => {
    const point = (x: number, y: number) => ({
      lat: y / 100,
      lng: x / 100,
      latLng: { x, y },
      record: { x, y },
    });
    const map = { latLngToContainerPoint: (p: { x: number; y: number }) => p };
    // Many distinct centers activate the indexed path. The later center
    // appears first in the spatial search and must win an exact distance tie.
    const prefix = Array.from({ length: 300 }, (_, i) => point(50 * i, 1000));
    const tie = [point(9, 0), point(-11, 0), point(-1, 0)];
    const moving = [19, 29, 34, 37, 39, 41].map(x => point(x, -100));
    for (const initial of [[], prefix]) {
      const input = [...initial, ...tie, ...moving];
      const result = MapCore.clusterPointsByPixel(map, input, 10).slice(initial.length);
      expect(result).toHaveLength(3);
      expect(result[0].points).toEqual([tie[0]]);
      expect(result[1].points).toEqual([tie[1], tie[2]]);
      expect(result[2].points).toEqual(moving);
      expect(result[2].records).toEqual(moving.map(item => item.record));
      expect(result[2].records[0]).toBe(moving[0].record);
      expect(result[2].centerLng).toBeCloseTo(moving.reduce((sum, item) => sum + item.lng, 0) / moving.length);
    }
  });

  it('keeps projected cluster ordering across zooms and index rebuilds', () => {
    const points = Array.from({ length: 400 }, (_, i) => ({
      lat: (i % 4) - 2,
      lng: i - 200,
      latLng: { lat: (i % 4) - 2, lng: i - 200 },
      record: { id: i },
    }));
    const pairs = points.flatMap(item => [item, { ...item, record: { id: item.record.id + 400 } }]);
    const map = { latLngToContainerPoint: (p: FakeLatLng) => ({ x: p.lng * 60, y: p.lat * 60 }) };
    const first = MapCore.clusterPointsByPixel(map, pairs);
    expect(first.map(g => g.records.map(r => r.id))).toEqual(points.map((_, i) => [i, i + 400]));
    expect(MapCore.clusterPointsByPixel(map, pairs, Infinity)).toHaveLength(1);
    expect(MapCore.clusterPointsByPixel(map, pairs)).toEqual(first);
    expect(MapCore.clusterPointsByPixel(map, [])).toEqual([]);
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
    // Popup is lazily bound ONLY on click when not zooming
    expect(clusterBadge.popupHtml).toBeUndefined();

    const fitCountBeforeClick = harness.fitBoundsCalls.length;
    clusterBadge.click();
    expect(harness.fitBoundsCalls.length).toBe(fitCountBeforeClick);
    expect(clusterBadge.popupOpened).toBe(true);
    expect(clusterBadge.popupHtml).toContain('Suite 100');
    expect(clusterBadge.popupHtml).toContain('Suite 200');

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

  it('P1: zoom-only cluster clicks fire 0 popupopen events and destroyed maps never leak popup clicks into another map', () => {
    // Simulate Leaflet multi-map DOM where each map has its own container and popup elements,
    // and where clicking a marker with a bound popup automatically fires `popupopen` (real Leaflet behavior).
    const mapRecords = new Map<
      HTMLElement,
      {
        zoomLevel: number;
        popupOpenCount: number;
        addedLayers: FakeMarker[];
        listeners: Map<string, Set<(e?: unknown) => void>>;
      }
    >();

    const multiMapL = {
      map: vi.fn((container: HTMLElement) => {
        const state = {
          zoomLevel: 2,
          popupOpenCount: 0,
          addedLayers: [] as FakeMarker[],
          listeners: new Map<string, Set<(e?: unknown) => void>>(),
        };
        mapRecords.set(container, state);

        const emit = (event: string, payload?: unknown) => {
          for (const cb of Array.from(state.listeners.get(event) ?? [])) {
            cb(payload);
          }
        };

        const fakeMap = {
          _container: container,
          _emit: emit,
          on: vi.fn((event: string, cb: (e?: unknown) => void) => {
            let set = state.listeners.get(event);
            if (!set) {
              set = new Set();
              state.listeners.set(event, set);
            }
            set.add(cb);
            return fakeMap;
          }),
          off: vi.fn((event: string, cb: (e?: unknown) => void) => {
            state.listeners.get(event)?.delete(cb);
            return fakeMap;
          }),
          getZoom: () => state.zoomLevel,
          getCenter: () => ({ lat: 40, lng: -74 }),
          getBounds: () => ({ getNorth: () => 50, getSouth: () => 30, getEast: () => -60, getWest: () => -90 }),
          fitBounds: vi.fn(() => fakeMap),
          latLngToContainerPoint: (ll: FakeLatLng) => {
            const scale = Math.pow(2, state.zoomLevel) * 2;
            return { x: (ll.lng + 180) * scale, y: (90 - ll.lat) * scale };
          },
          invalidateSize: vi.fn(),
          remove: vi.fn(),
        };
        return fakeMap;
      }),
      control: { attribution: vi.fn(() => ({ addTo: vi.fn() })) },
      tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
      layerGroup: vi.fn(() => {
        let boundContainer: HTMLElement | null = null;
        const group = {
          addTo: vi.fn((m: { _container: HTMLElement }) => {
            boundContainer = m._container;
            return group;
          }),
          clearLayers: vi.fn(() => {
            if (boundContainer) mapRecords.get(boundContainer)!.addedLayers.length = 0;
          }),
          addLayer: vi.fn((layer: FakeMarker & { _ownerContainer?: HTMLElement }) => {
            if (boundContainer) {
              layer._ownerContainer = boundContainer;
              mapRecords.get(boundContainer)!.addedLayers.push(layer);
            }
          }),
        };
        return group;
      }),
      latLng: (lat: number, lng: number): FakeLatLng => ({ lat, lng }),
      latLngBounds: (pts: FakeLatLng[]) => ({ _points: pts }),
      divIcon: (options: FakeDivIcon['options']): FakeDivIcon => ({ __isDivIcon: true, options }),
      marker: (pos: FakeLatLng | [number, number], options?: { icon?: FakeDivIcon }): FakeMarker => {
        const latLng: FakeLatLng = Array.isArray(pos) ? { lat: pos[0], lng: pos[1] } : pos;
        const handlers = new Map<string, Array<() => void>>();
        let currentPopupEl: HTMLDivElement | null = null;

        const openPopupOnOwner = (ownerContainer: HTMLElement | undefined, html: string) => {
          if (!ownerContainer) return;
          const st = mapRecords.get(ownerContainer);
          if (!st) return;
          st.popupOpenCount++;
          currentPopupEl = document.createElement('div');
          currentPopupEl.className = 'leaflet-popup';
          currentPopupEl.innerHTML = html;
          ownerContainer.appendChild(currentPopupEl);
          for (const cb of Array.from(st.listeners.get('popupopen') ?? [])) {
            cb({ popup: { getElement: () => currentPopupEl } });
          }
        };

        const marker: FakeMarker & { _ownerContainer?: HTMLElement } = {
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
            if (this.popupHtml) {
              openPopupOnOwner(this._ownerContainer, this.popupHtml);
            }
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
            // Real Leaflet opens a pre-bound popup BEFORE/ALONGSIDE custom click handlers
            if (this.popupHtml) {
              this.openPopup();
            }
            for (const cb of handlers.get('click') ?? []) {
              cb();
            }
          },
        };
        return marker;
      },
    };

    (globalThis as Record<string, unknown>)['L'] = multiMapL;

    const callbacks: string[] = [];
    const hostRoot = document.createElement('div');
    document.body.appendChild(hostRoot);

    try {
      // Mount Map A with an open single-record popup
      const containerA = document.createElement('div');
      hostRoot.appendChild(containerA);
      const engineA = MapCore.createEngine({
        container: containerA,
        clusterMarkers: false,
        onPopupRecordClick: (id) => callbacks.push(`A:${id}`),
      });
      engineA.render([{ ID: 'rec-A', Name: 'Map A Record', __mj_Latitude: 40.71, __mj_Longitude: -74.0 }], 'point');
      const markerA = mapRecords.get(containerA)!.addedLayers[0];
      markerA.click();
      expect(mapRecords.get(containerA)!.popupOpenCount).toBe(1);

      // Mount and destroy 4 transient maps B0..B3, clicking a zoomable cluster on each before destroy
      for (let i = 0; i < 4; i++) {
        const containerB = document.createElement('div');
        hostRoot.appendChild(containerB);
        const engineB = MapCore.createEngine({
          container: containerB,
          clusterMarkers: true,
          onPopupRecordClick: (id) => callbacks.push(`B${i}:${id}`),
        });
        engineB.render(
          [
            { ID: `b-${i}-1`, Name: `B${i} One`, __mj_Latitude: 40.71, __mj_Longitude: -74.0 },
            { ID: `b-${i}-2`, Name: `B${i} Two`, __mj_Latitude: 40.75, __mj_Longitude: -74.05 },
          ],
          'point',
        );
        const clusterB = mapRecords.get(containerB)!.addedLayers[0];
        clusterB.click();

        // Zoom-only cluster click MUST fire 0 popupopen events
        expect(mapRecords.get(containerB)!.popupOpenCount).toBe(0);

        engineB.destroy();
        // Verify popupopen/popupclose listeners were detached on destroy
        expect(mapRecords.get(containerB)!.listeners.get('popupopen')?.size ?? 0).toBe(0);
        expect(mapRecords.get(containerB)!.listeners.get('popupclose')?.size ?? 0).toBe(0);
        containerB.remove();
      }

      // Clicking the popup record inside Map A MUST invoke ONLY Map A's callback once
      const linkInA = containerA.querySelector('.mj-map-popup-record') as HTMLElement;
      expect(linkInA).not.toBeNull();
      linkInA.click();
      expect(callbacks).toEqual(['A:rec-A']);

      engineA.destroy();
    } finally {
      hostRoot.remove();
    }
  });

  it('P1: cluster popup can be closed and reopened cleanly on subsequent clicks without Leaflet toggle conflict', () => {
    const harness = createFakeLeaflet(3);
    const openedPopups: Array<{ latLng: FakeLatLng; html: string; isOpen: boolean }> = [];
    const popupTracker: { current: { latLng: FakeLatLng; html: string; isOpen: boolean } | null } = { current: null };

    // Simulate Leaflet's L.popup().setLatLng().setContent().openOn(map)
    harness.globalL['popup'] = () => {
      const popupState = { latLng: { lat: 0, lng: 0 }, html: '', isOpen: false };
      const api = {
        setLatLng(ll: FakeLatLng) {
          popupState.latLng = ll;
          return api;
        },
        setContent(html: string) {
          popupState.html = html;
          return api;
        },
        openOn() {
          popupState.isOpen = true;
          popupTracker.current = popupState;
          openedPopups.push(popupState);
          return api;
        },
      };
      return api;
    };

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

    const clusterBadge = harness.addedLayers[0];
    // 1st click opens popup via standalone L.popup (no conflicting bindPopup installed on marker)
    clusterBadge.click();
    expect(clusterBadge.popupHtml).toBeUndefined();
    expect(openedPopups).toHaveLength(1);
    expect(popupTracker.current?.isOpen).toBe(true);
    expect(popupTracker.current?.html).toContain('Suite 100');

    // User closes popup
    const getCurrent = () => popupTracker.current;
    getCurrent()!.isOpen = false;
    popupTracker.current = null;

    // 2nd click reopens popup cleanly!
    clusterBadge.click();
    expect(openedPopups).toHaveLength(2);
    expect(getCurrent()?.isOpen).toBe(true);
    expect(getCurrent()?.html).toContain('Suite 200');

    engine.destroy();
  });
});
