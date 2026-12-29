/**
 * @file map-core.js — Framework-agnostic Leaflet map engine for MemberJunction.
 *
 * Provides point markers, heatmap, and choropleth rendering with optional
 * GeoDataEngine integration for coordinate-based region resolution.
 *
 * Consumed by:
 * - Angular ng-map-view (via npm import)
 * - React simple-map.js (via @file: embedding in component spec)
 *
 * @requires L (Leaflet 1.9.4) — must be available as a global
 */
var MapCore = (function () {
    'use strict';

    // ================================================================
    // Constants
    // ================================================================

    var DEFAULT_COLORS = [
        '#3498db', '#2ecc71', '#e74c3c', '#f39c12', '#9b59b6',
        '#1abc9c', '#e67e22', '#2980b9', '#27ae60', '#c0392b',
        '#16a085', '#d35400', '#8e44ad', '#2c3e50', '#f1c40f'
    ];

    var HEATMAP_FILL_COLOR = '#e74c3c';
    var HEATMAP_STROKE_COLOR = '#c0392b';
    var UNMATCHED_COLOR = '#95a5a6';
    var DEFAULT_CLUSTER_PIXEL_RADIUS = 56;
    var DEFAULT_CLUSTER_MAX_ZOOM = 16;

    // ================================================================
    // Helpers
    // ================================================================

    /** Escape HTML for safe text and attribute popup content (including quotes). */
    function escapeHtml(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /** Read a field from a record, supporting BaseEntity .Get() and plain objects. */
    function getField(record, fieldName) {
        if (record && typeof record.Get === 'function') {
            return record.Get(fieldName);
        }
        return record ? record[fieldName] : undefined;
    }

    /** Get a numeric field value, returning null if not a valid number. */
    function getNumericField(record, fieldName) {
        var val = getField(record, fieldName);
        if (val == null) return null;
        var num = Number(val);
        return isNaN(num) ? null : num;
    }

    function defaultGetRecordId(record) {
        var id = getField(record, 'ID') || getField(record, 'id') || '';
        return String(id);
    }

    function defaultGetRecordName(record) {
        var name = getField(record, 'Name') || getField(record, 'name') || 'Record';
        return String(name);
    }

    // ================================================================
    // Spatial Clustering
    // ================================================================

    // Chrome crossed over between 160 and 320 projected centers. Heatmap
    // trials also favored scanning small groups before indexing the seeds.
    var CLUSTER_GRID_THRESHOLD = 256;

    /**
     * Group nearby points within a lat/lng radius into clusters.
     * Returns clusters with center coordinates and member records.
     * Pure math — no Leaflet dependency.
     *
     * @param {Array<{lat: number, lng: number, record: Object}>} items
     * @param {number} radiusDegrees
     * @returns {Array<{centerLat: number, centerLng: number, records: Object[]}>}
     */
    function spatialCluster(items, radiusDegrees) {
        // The first seed that can claim a point wins. Visiting points in
        // input order and checking earlier seeds preserves both membership
        // and the addition order used to compute each center.
        var seeds = [];
        var clusters = [];
        var grid = null;
        var size = radiusDegrees * 2;
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            if (!grid && seeds.length === CLUSTER_GRID_THRESHOLD && size > 0 && Number.isFinite(size)) {
                grid = new Map();
                for (var s = 0; s < seeds.length; s++) indexCluster(grid, seeds[s], size);
            }
            var seed = grid
                ? firstSeedInGrid(grid, item, size, radiusDegrees)
                : firstSeed(seeds, item, radiusDegrees, null);
            if (seed) {
                seed.cluster.records.push(item.record);
                seed.cluster.centerLat += item.lat;
                seed.cluster.centerLng += item.lng;
            } else {
                var cluster = { centerLat: item.lat, centerLng: item.lng, records: [item.record] };
                seed = { cx: item.lat, cy: item.lng, order: seeds.length, cluster: cluster };
                seeds.push(seed);
                clusters.push(cluster);
                if (grid) indexCluster(grid, seed, size);
            }
        }
        for (var c = 0; c < clusters.length; c++) {
            var result = clusters[c];
            result.centerLat /= result.records.length;
            result.centerLng /= result.records.length;
        }
        return clusters;
    }

    function firstSeed(seeds, point, radius, best) {
        for (var i = 0; i < seeds.length; i++) {
            var seed = seeds[i];
            if (best && seed.order >= best.order) break;
            if (Math.abs(point.lat - seed.cx) <= radius &&
                Math.abs(point.lng - seed.cy) <= radius) return seed;
        }
        return best;
    }

    function firstSeedInGrid(grid, item, size, radius) {
        var x = Math.floor(item.lat / size);
        var y = Math.floor(item.lng / size);
        var best = null;
        for (var i = -1; i <= 1; i++) {
            var column = grid.get(x + i);
            if (!column) continue;
            for (var j = -1; j <= 1; j++) {
                var cell = column.get(y + j);
                if (cell) best = firstSeed(cell, item, radius, best);
            }
        }
        return best;
    }

    // ================================================================
    // Point-in-Polygon (ray-casting)
    // ================================================================

    /**
     * Ray-casting point-in-polygon test.
     * @param {number} lat
     * @param {number} lng
     * @param {Array<[number, number]>} ring - GeoJSON ring ([lng, lat] pairs)
     * @returns {boolean}
     */
    function pointInPolygon(lat, lng, ring) {
        var inside = false;
        for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            // GeoJSON coordinates are [longitude, latitude]
            var xi = ring[i][0], yi = ring[i][1];
            var xj = ring[j][0], yj = ring[j][1];
            var intersect = ((yi > lat) !== (yj > lat)) &&
                (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    }

    // ================================================================
    // Popup HTML Construction
    // ================================================================

    /**
     * Build clickable popup HTML for a cluster of records.
     * Shows first N records as links, "and X more..." overflow.
     */
    function buildClusterPopup(records, title, config) {
        var maxShow = config.maxPopupRecords || 5;
        var shown = records.slice(0, maxShow);
        var remaining = records.length - maxShow;
        var getId = config.getRecordId || defaultGetRecordId;
        var getName = config.getRecordName || defaultGetRecordName;

        var html = '<div style="font-size:12px;min-width:160px;">' +
            '<b>' + escapeHtml(title) + '</b>' +
            '<hr style="margin:4px 0;border-color:#e5e7eb;">';

        for (var i = 0; i < shown.length; i++) {
            var name = getName(shown[i]);
            var recordId = getId(shown[i]);
            html += '<div style="padding:2px 0;cursor:pointer;color:#2563eb;" ' +
                'class="mj-map-popup-record" data-record-id="' + escapeHtml(recordId) + '">' +
                escapeHtml(name) + '</div>';
        }

        if (remaining > 0) {
            html += '<div style="padding:4px 0 0;color:#6b7280;font-style:italic;">' +
                'and ' + remaining + ' more...</div>';
        }

        html += '</div>';
        return html;
    }

    /** Build popup for a single record (point mode). */
    function buildSinglePopup(record, config) {
        var getId = config.getRecordId || defaultGetRecordId;
        var getName = config.getRecordName || defaultGetRecordName;
        var name = getName(record);
        var recordId = getId(record);
        return '<div style="font-size:12px;min-width:120px;">' +
            '<div style="padding:2px 0;cursor:pointer;color:#2563eb;" ' +
            'class="mj-map-popup-record" data-record-id="' + escapeHtml(recordId) + '">' +
            '<b>' + escapeHtml(name) + '</b></div></div>';
    }

    // ================================================================
    // Popup Click Handler
    // ================================================================

    function setupPopupClickHandler(map, config, container) {
        var destroyed = false;
        var activePopupEl = null;
        var activePopupClickHandler = null;

        function detachActivePopup() {
            if (activePopupEl && activePopupClickHandler && typeof activePopupEl.removeEventListener === 'function') {
                activePopupEl.removeEventListener('click', activePopupClickHandler);
            }
            activePopupEl = null;
            activePopupClickHandler = null;
        }

        function onPopupOpen(e) {
            if (destroyed) return;
            detachActivePopup();

            var popupEl = (e && e.popup && typeof e.popup.getElement === 'function')
                ? e.popup.getElement()
                : null;
            var scopeEl = popupEl || container;
            if (!scopeEl || typeof scopeEl.addEventListener !== 'function') return;

            activePopupEl = scopeEl;
            activePopupClickHandler = function (clickEvent) {
                if (destroyed) return;
                var target = clickEvent && clickEvent.target;
                var link = target && typeof target.closest === 'function'
                    ? target.closest('.mj-map-popup-record')
                    : null;
                if (!link) return;
                if (typeof scopeEl.contains === 'function' && !scopeEl.contains(link)) {
                    return;
                }
                var recordId = link.getAttribute('data-record-id') || '';
                if (config.onPopupRecordClick) {
                    config.onPopupRecordClick(recordId);
                }
            };
            scopeEl.addEventListener('click', activePopupClickHandler);
        }

        function onPopupClose() {
            detachActivePopup();
        }

        map.on('popupopen', onPopupOpen);
        map.on('popupclose', onPopupClose);

        return function cleanupPopupClickHandler() {
            destroyed = true;
            detachActivePopup();
            if (map && typeof map.off === 'function') {
                map.off('popupopen', onPopupOpen);
                map.off('popupclose', onPopupClose);
            }
        };
    }

    // ================================================================
    // Bounds Fitting
    // ================================================================

    function fitBounds(map, bounds, maxZoom) {
        if (bounds.length > 0) {
            var boundsObj = L.latLngBounds(bounds);
            map.fitBounds(boundsObj, { padding: [30, 30], maxZoom: maxZoom || 14 });
        }
    }

    // ================================================================
    // Rendering: GeoJSON Boundary Region
    // ================================================================

    /**
     * Render a single GeoJSON boundary region with shading.
     * Returns true if rendered successfully, false if fallback needed.
     */
    function renderBoundaryRegion(layer, regionName, boundaryGeoJSON, records, color, groupBy, config) {
        if (!boundaryGeoJSON) return false;

        try {
            var geojson = typeof boundaryGeoJSON === 'string'
                ? JSON.parse(boundaryGeoJSON)
                : boundaryGeoJSON;

            var geoLayer = L.geoJSON(geojson, {
                style: {
                    fillColor: color,
                    fillOpacity: 0.35,
                    color: color,
                    weight: 2,
                    opacity: 0.8
                }
            });

            geoLayer.bindPopup(buildClusterPopup(records, regionName + ' (' + records.length + ')', config));

            if (config.onRegionClick) {
                (function (name, recs, gb) {
                    geoLayer.on('click', function () {
                        config.onRegionClick({
                            regionName: name,
                            groupBy: gb,
                            recordCount: recs.length,
                            records: recs
                        });
                    });
                })(regionName, records, groupBy);
            }

            layer.addLayer(geoLayer);
            return true;
        } catch (e) {
            console.warn('[MapCore] GeoJSON render failed for "' + regionName + '"', e);
            return false;
        }
    }

    // ================================================================
    // Rendering: Circle Fallback
    // ================================================================

    /** Render a colored circle marker as fallback for regions without boundary data. */
    function renderCircleFallback(layer, regionName, records, color, config) {
        var latField = config.latitudeField || '__mj_Latitude';
        var lngField = config.longitudeField || '__mj_Longitude';
        var sumLat = 0, sumLng = 0, count = 0;

        for (var i = 0; i < records.length; i++) {
            var lat = getNumericField(records[i], latField);
            var lng = getNumericField(records[i], lngField);
            if (lat && lng) { sumLat += lat; sumLng += lng; count++; }
        }

        if (count > 0) {
            var radius = Math.min(15 + records.length * 5, 50);
            var circle = L.circleMarker([sumLat / count, sumLng / count], {
                radius: radius,
                fillColor: color,
                fillOpacity: 0.45,
                color: color,
                weight: 2,
                opacity: 0.85
            });
            circle.bindPopup(buildClusterPopup(records, regionName + ' (' + records.length + ')', config));
            layer.addLayer(circle);
        }
    }

    // ================================================================
    // Rendering: Point Markers (individual + zoom-aware clustering)
    // ================================================================

    function nearestByScan(clusters, entry, radiusSq) {
        var matched = null;
        var bestDistSq = radiusSq;
        for (var c = 0; c < clusters.length; c++) {
            var cl = clusters[c];
            var dx = entry.x - cl.cx;
            var dy = entry.y - cl.cy;
            var distSq = dx * dx + dy * dy;
            if (distSq <= bestDistSq) {
                bestDistSq = distSq;
                matched = cl;
            }
        }
        return matched;
    }

    // Heatmap seeds stay in their original cell and bucket order. For
    // projected markers, reindex any centroid that crosses a cell boundary.
    function indexCluster(grid, cluster, size) {
        var x = Math.floor(cluster.cx / size);
        var y = Math.floor(cluster.cy / size);
        if (cluster.cellX === x && cluster.cellY === y) return;
        if (cluster.cellX !== undefined) {
            var previous = grid.get(cluster.cellX);
            var bucket = previous.get(cluster.cellY);
            bucket.splice(bucket.indexOf(cluster), 1);
            if (!bucket.length) previous.delete(cluster.cellY);
            if (!previous.size) grid.delete(cluster.cellX);
        }
        cluster.cellX = x;
        cluster.cellY = y;
        var column = grid.get(x);
        if (!column) {
            column = new Map();
            grid.set(x, column);
        }
        var cell = column.get(y);
        if (!cell) {
            cell = [];
            column.set(y, cell);
        }
        cell.push(cluster);
    }

    function nearestInGrid(grid, entry, size, radiusSq) {
        var x = Math.floor(entry.x / size);
        var y = Math.floor(entry.y / size);
        var best = null;
        var distance = radiusSq;
        for (var i = -1; i <= 1; i++) {
            var column = grid.get(x + i);
            if (!column) continue;
            for (var j = -1; j <= 1; j++) {
                var cell = column.get(y + j);
                if (!cell) continue;
                for (var k = 0; k < cell.length; k++) {
                    var cluster = cell[k];
                    var dx = entry.x - cluster.cx;
                    var dy = entry.y - cluster.cy;
                    var d = dx * dx + dy * dy;
                    if (d < distance || (d === distance && (!best || cluster.order > best.order))) {
                        distance = d;
                        best = cluster;
                    }
                }
            }
        }
        return best;
    }

    function clusterWithoutProjection(pointItems) {
        var fallback = spatialCluster(pointItems, 2.0);
        // The same record can occur at multiple coordinates. Reproduce
        // the original membership test once for each distinct cluster
        // containing that reference, then replay points in input order.
        var groups = new Map();
        var mapped = fallback.map(function (cluster) {
            var result = {
                centerLat: cluster.centerLat,
                centerLng: cluster.centerLng,
                points: [],
                records: cluster.records
            };
            for (var i = 0; i < cluster.records.length; i++) {
                var record = cluster.records[i];
                if (Number.isNaN(record)) continue; // indexOf never matches NaN
                var list = groups.get(record);
                if (!list) groups.set(record, [result]);
                else if (list[list.length - 1] !== result) list.push(result);
            }
            return result;
        });
        for (var p = 0; p < pointItems.length; p++) {
            var targets = groups.get(pointItems[p].record);
            if (targets) {
                for (var t = 0; t < targets.length; t++) targets[t].points.push(pointItems[p]);
            }
        }
        return mapped;
    }

    /**
     * Cluster projected map points by screen-space pixel radius so nearby points
     * merge cleanly at low zoom levels and split naturally as the user zooms in.
     *
     * @param {Object} map - Leaflet map instance with latLngToContainerPoint()
     * @param {Array<{lat: number, lng: number, latLng: Object, record: Object}>} pointItems
     * @param {number} [radiusPx]
     * @returns {Array<{centerLat: number, centerLng: number, points: Array, records: Array}>}
     */
    function clusterPointsByPixel(map, pointItems, radiusPx) {
        var radius = (typeof radiusPx === 'number' && radiusPx > 0) ? radiusPx : DEFAULT_CLUSTER_PIXEL_RADIUS;
        if (!map || typeof map.latLngToContainerPoint !== 'function') {
            return clusterWithoutProjection(pointItems);
        }

        var radiusSq = radius * radius;
        var projected = [];
        for (var i = 0; i < pointItems.length; i++) {
            var pt = map.latLngToContainerPoint(pointItems[i].latLng);
            projected.push({
                item: pointItems[i],
                x: pt.x,
                y: pt.y
            });
        }

        var grid = null;
        // A cell two radii wide leaves room for floating-point rounding at
        // inclusive radius boundaries. The exact distance still decides.
        var cellSize = radius * 2;
        var clusters = [];
        for (var p = 0; p < projected.length; p++) {
            var entry = projected[p];
            if (!grid && clusters.length === CLUSTER_GRID_THRESHOLD && radiusSq > 0 && Number.isFinite(radiusSq)) {
                grid = new Map();
                for (var k = 0; k < clusters.length; k++) indexCluster(grid, clusters[k], cellSize);
            }
            var matched = grid
                ? nearestInGrid(grid, entry, cellSize, radiusSq)
                : nearestByScan(clusters, entry, radiusSq);
            if (matched) {
                matched.points.push(entry.item);
                matched.records.push(entry.item.record);
                matched.sumLat += entry.item.lat;
                matched.sumLng += entry.item.lng;
                matched.sumX += entry.x;
                matched.sumY += entry.y;
                var n = matched.points.length;
                matched.cx = matched.sumX / n;
                matched.cy = matched.sumY / n;
                if (grid) indexCluster(grid, matched, cellSize);
            } else {
                clusters.push({
                    order: clusters.length,
                    points: [entry.item],
                    records: [entry.item.record],
                    sumLat: entry.item.lat,
                    sumLng: entry.item.lng,
                    sumX: entry.x,
                    sumY: entry.y,
                    cx: entry.x,
                    cy: entry.y
                });
                if (grid) indexCluster(grid, clusters[clusters.length - 1], cellSize);
            }
        }

        var results = [];
        for (var r = 0; r < clusters.length; r++) {
            var res = clusters[r];
            results.push({
                centerLat: res.sumLat / res.points.length,
                centerLng: res.sumLng / res.points.length,
                points: res.points,
                records: res.records
            });
        }
        return results;
    }

    /**
     * Build a crisp, accessible numbered cluster badge icon scaled by cluster size tier.
     * Uses MJ semantic CSS tokens with safe hex fallbacks for standalone consumers.
     */
    function buildClusterMarkerIcon(count) {
        var tier = count >= 50 ? 'lg' : (count >= 10 ? 'md' : 'sm');
        var size = tier === 'lg' ? 52 : (tier === 'md' ? 44 : 36);
        var fontSize = tier === 'lg' ? 14 : (tier === 'md' ? 13 : 12);
        var bg = tier === 'lg'
            ? 'var(--mj-brand-primary-hover, #1d4ed8)'
            : (tier === 'md' ? 'var(--mj-status-info, #0284c7)' : 'var(--mj-brand-primary, #2563eb)');

        var html =
            '<div class="mj-map-cluster-badge mj-map-cluster-badge--' + tier + '" ' +
            'style="width:' + size + 'px;height:' + size + 'px;line-height:' + (size - 4) + 'px;' +
            'border-radius:9999px;background:' + bg + ';color:var(--mj-text-inverse, #ffffff);' +
            'border:2px solid var(--mj-text-inverse, #ffffff);' +
            'box-shadow:0 0 0 5px rgba(37,99,235,0.28),0 3px 10px rgba(0,0,0,0.28);' +
            'text-align:center;font-weight:700;font-size:' + fontSize + 'px;' +
            'font-family:inherit;user-select:none;box-sizing:border-box;">' +
            escapeHtml(String(count)) +
            '</div>';

        return L.divIcon({
            className: 'mj-map-cluster-icon mj-map-cluster-icon--' + tier,
            html: html,
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2]
        });
    }

    function addSinglePointMarker(targetLayer, item, config) {
        var marker = L.marker(item.latLng);
        marker.bindPopup(buildSinglePopup(item.record, config));

        if (config.onMarkerClick) {
            (function (rec, la, ln) {
                marker.on('click', function () {
                    var getId = config.getRecordId || defaultGetRecordId;
                    config.onMarkerClick({
                        recordId: getId(rec),
                        lat: la,
                        lng: ln,
                        record: rec
                    });
                });
            })(item.record, item.lat, item.lng);
        }

        targetLayer.addLayer(marker);
    }

    function renderPointMarkers(map, layer, records, config, options) {
        var opts = options || {};
        var preserveViewport = opts.preserveViewport === true;
        var latField = config.latitudeField || '__mj_Latitude';
        var lngField = config.longitudeField || '__mj_Longitude';
        var bounds = [];
        var pointItems = [];

        for (var i = 0; i < records.length; i++) {
            var record = records[i];
            var lat = getNumericField(record, latField);
            var lng = getNumericField(record, lngField);
            if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) continue;

            var latLng = L.latLng(lat, lng);
            bounds.push(latLng);
            pointItems.push({ lat: lat, lng: lng, latLng: latLng, record: record });
        }

        var wantCluster = config.clusterMarkers !== false;
        var usePluginCluster = wantCluster && (typeof L.markerClusterGroup === 'function');
        var useBuiltInCluster = wantCluster && !usePluginCluster;

        // Fit bounds BEFORE built-in pixel clustering so screen-space clustering runs
        // at the final fitted zoom level rather than the initial zoom.
        if (!preserveViewport) {
            fitBounds(map, bounds, config.maxZoom);
        }

        if (useBuiltInCluster) {
            var clusterMaxZoom = config.clusterMaxZoom || DEFAULT_CLUSTER_MAX_ZOOM;
            var clusters = clusterPointsByPixel(map, pointItems, config.clusterPixelRadius);

            for (var c = 0; c < clusters.length; c++) {
                var cl = clusters[c];
                if (cl.points.length === 1) {
                    addSinglePointMarker(layer, cl.points[0], config);
                    continue;
                }

                var clusterIcon = typeof L.divIcon === 'function'
                    ? buildClusterMarkerIcon(cl.records.length)
                    : undefined;
                var clusterMarker = clusterIcon
                    ? L.marker([cl.centerLat, cl.centerLng], { icon: clusterIcon })
                    : L.marker([cl.centerLat, cl.centerLng]);

                var clusterLatLngs = [];
                var minLat = cl.points[0].lat, maxLat = cl.points[0].lat;
                var minLng = cl.points[0].lng, maxLng = cl.points[0].lng;
                for (var k = 0; k < cl.points.length; k++) {
                    clusterLatLngs.push(cl.points[k].latLng);
                    if (cl.points[k].lat < minLat) minLat = cl.points[k].lat;
                    if (cl.points[k].lat > maxLat) maxLat = cl.points[k].lat;
                    if (cl.points[k].lng < minLng) minLng = cl.points[k].lng;
                    if (cl.points[k].lng > maxLng) maxLng = cl.points[k].lng;
                }
                var samePoint = (Math.abs(maxLat - minLat) < 1e-6) && (Math.abs(maxLng - minLng) < 1e-6);

                (function (cMarker, latLngList, recordsInCluster, isSamePoint, maxZ) {
                    cMarker.on('click', function () {
                        var currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 0;
                        if (!isSamePoint && currentZoom < maxZ && typeof map.fitBounds === 'function') {
                            map.fitBounds(L.latLngBounds(latLngList), {
                                padding: [48, 48],
                                maxZoom: maxZ
                            });
                            return;
                        }
                        var popupTitle = recordsInCluster.length + ' records in cluster';
                        var popupHtml = buildClusterPopup(recordsInCluster, popupTitle, config);
                        // Prefer a standalone L.popup().openOn(map) so Leaflet never attaches a
                        // conflicting marker click-toggle handler that closes the popup on reopen.
                        if (typeof L.popup === 'function') {
                            L.popup()
                                .setLatLng(typeof cMarker.getLatLng === 'function' ? cMarker.getLatLng() : latLngList[0])
                                .setContent(popupHtml)
                                .openOn(map);
                        } else if (
                            typeof cMarker.bindPopup === 'function' &&
                            typeof cMarker.openPopup === 'function' &&
                            (typeof cMarker.getPopup !== 'function' || !cMarker.getPopup())
                        ) {
                            cMarker.bindPopup(popupHtml).openPopup();
                        }
                    });
                })(clusterMarker, clusterLatLngs, cl.records, samePoint, clusterMaxZoom);

                layer.addLayer(clusterMarker);
            }

            return bounds.length;
        }

        if (usePluginCluster) {
            var clusterGroup = L.markerClusterGroup({
                maxClusterRadius: 50,
                spiderfyOnMaxZoom: true,
                showCoverageOnHover: false
            });
            for (var p = 0; p < pointItems.length; p++) {
                addSinglePointMarker(clusterGroup, pointItems[p], config);
            }
            layer.addLayer(clusterGroup);
            return bounds.length;
        }

        // Individual unclustered points mode (clusterMarkers === false)
        for (var u = 0; u < pointItems.length; u++) {
            addSinglePointMarker(layer, pointItems[u], config);
        }

        return bounds.length;
    }

    // ================================================================
    // Rendering: Heatmap (density circles via spatial clustering)
    // ================================================================

    function renderHeatmap(map, layer, records, config) {
        var latField = config.latitudeField || '__mj_Latitude';
        var lngField = config.longitudeField || '__mj_Longitude';
        var bounds = [];
        var recordsWithCoords = [];

        for (var i = 0; i < records.length; i++) {
            var record = records[i];
            var lat = getNumericField(record, latField);
            var lng = getNumericField(record, lngField);
            if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) continue;
            bounds.push(L.latLng(lat, lng));
            recordsWithCoords.push({ lat: lat, lng: lng, record: record });
        }

        var clusters = spatialCluster(recordsWithCoords, config.clusterRadius || 2.0);

        for (var c = 0; c < clusters.length; c++) {
            var cluster = clusters[c];
            var radius = Math.min(12 + cluster.records.length * 5, 40);
            var opacity = Math.min(0.3 + cluster.records.length * 0.08, 0.85);

            var circle = L.circleMarker([cluster.centerLat, cluster.centerLng], {
                radius: radius,
                fillColor: HEATMAP_FILL_COLOR,
                fillOpacity: opacity,
                color: HEATMAP_STROKE_COLOR,
                weight: 1,
                opacity: 0.7
            });

            var title = cluster.records.length + ' record' + (cluster.records.length !== 1 ? 's' : '');
            circle.bindPopup(buildClusterPopup(cluster.records, title, config));

            if (config.onRegionClick) {
                (function (cl) {
                    circle.on('click', function () {
                        config.onRegionClick({
                            regionName: 'Cluster (' + cl.records.length + ' records)',
                            groupBy: 'cluster',
                            recordCount: cl.records.length,
                            records: cl.records
                        });
                    });
                })(cluster);
            }

            layer.addLayer(circle);
        }

        fitBounds(map, bounds, config.maxZoom);
        return bounds.length;
    }

    // ================================================================
    // Rendering: Boundary (one polygon per record)
    // ================================================================

    /**
     * Render one GeoJSON polygon per record using a boundary field.
     * Each record is expected to carry its own GeoJSON in config.boundaryField.
     * Records without boundary data fall back to a centroid marker if lat/lng exist.
     */
    function renderBoundary(map, layer, records, config) {
        var boundaryField = config.boundaryField || 'BoundaryGeoJSON';
        var latField = config.latitudeField || '__mj_Latitude';
        var lngField = config.longitudeField || '__mj_Longitude';
        var colors = config.colors || DEFAULT_COLORS;
        var getId = config.getRecordId || defaultGetRecordId;
        var getName = config.getRecordName || defaultGetRecordName;
        var bounds = [];

        for (var i = 0; i < records.length; i++) {
            var record = records[i];
            var color = colors[i % colors.length];
            var name = getName(record);
            var boundaryRaw = getField(record, boundaryField);

            if (boundaryRaw) {
                try {
                    var geojson = typeof boundaryRaw === 'string'
                        ? JSON.parse(boundaryRaw) : boundaryRaw;

                    // IIFE: capture color/record/name/id per iteration. Without it,
                    // mouseout/getBounds reference loop-shared variables and use the
                    // last iteration's values for every polygon.
                    (function (rec, recName, recColor, recId) {
                        var baseStyle = {
                            fillColor: recColor,
                            fillOpacity: 0.5,
                            color: recColor,
                            weight: 2,
                            opacity: 0.8
                        };

                        var geoLayer = L.geoJSON(geojson, {
                            style: baseStyle,
                            onEachFeature: function (feature, featureLayer) {
                                featureLayer.on({
                                    mouseover: function (e) {
                                        e.target.setStyle({ fillOpacity: 0.8, weight: 3 });
                                        if (e.target.bringToFront) e.target.bringToFront();
                                    },
                                    mouseout: function (e) {
                                        e.target.setStyle(baseStyle);
                                    }
                                });
                            }
                        });

                        geoLayer.bindTooltip(escapeHtml(recName), { sticky: true, direction: 'auto' });
                        geoLayer.bindPopup(buildSinglePopup(rec, config));

                        // Fire onMarkerClick for per-record clicks
                        geoLayer.on('click', function () {
                            if (config.onMarkerClick) {
                                config.onMarkerClick({
                                    recordId: recId,
                                    lat: 0,
                                    lng: 0,
                                    record: rec
                                });
                            }
                            // Also fire onRegionClick so parent components can use either event
                            if (config.onRegionClick) {
                                config.onRegionClick({
                                    regionName: recName,
                                    groupBy: 'boundary',
                                    recordCount: 1,
                                    records: [rec]
                                });
                            }
                        });

                        layer.addLayer(geoLayer);

                        // Collect bounds from the rendered layer
                        var layerBounds = geoLayer.getBounds();
                        if (layerBounds && layerBounds.isValid()) {
                            bounds.push(layerBounds.getSouthWest());
                            bounds.push(layerBounds.getNorthEast());
                        }
                    })(record, name, color, getId(record));
                } catch (e) {
                    console.warn('[MapCore] Boundary GeoJSON parse failed for "' + name + '"', e);
                }
            } else {
                // Fallback to centroid marker if lat/lng available
                var lat = getNumericField(record, latField);
                var lng = getNumericField(record, lngField);
                if (lat != null && lng != null) {
                    var marker = L.circleMarker([lat, lng], {
                        radius: 8, fillColor: color, fillOpacity: 0.6,
                        color: color, weight: 2, opacity: 0.8
                    });
                    marker.bindTooltip(escapeHtml(name), { sticky: true });
                    marker.bindPopup(buildSinglePopup(record, config));
                    if (config.onMarkerClick) {
                        (function (rec, la, ln) {
                            marker.on('click', function () {
                                config.onMarkerClick({ recordId: getId(rec), lat: la, lng: ln, record: rec });
                            });
                        })(record, lat, lng);
                    }
                    layer.addLayer(marker);
                    bounds.push(L.latLng(lat, lng));
                }
            }
        }

        fitBounds(map, bounds, config.maxZoom);
        return bounds.length > 0 ? records.length : 0;
    }

    // ================================================================
    // Rendering: Choropleth — coordinate-based (with GeoResolver)
    // ================================================================

    function renderChoroplethWithGeoResolver(map, layer, records, config) {
        var latField = config.latitudeField || '__mj_Latitude';
        var lngField = config.longitudeField || '__mj_Longitude';
        var geo = config.geoResolver;
        var colors = config.colors || DEFAULT_COLORS;
        var bounds = [];

        // Group records by resolved country/state
        var recordsByCountryId = {};
        var countryInfoById = {};
        var recordsByStateId = {};
        var stateInfoById = {};
        var unmatchedRecords = [];

        for (var i = 0; i < records.length; i++) {
            var record = records[i];
            var lat = getNumericField(record, latField);
            var lng = getNumericField(record, lngField);
            if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) continue;
            bounds.push(L.latLng(lat, lng));

            var resolution = geo.ResolvePointToLocation(lat, lng);

            if (resolution.Country) {
                var countryId = String(resolution.Country.ID).toLowerCase();
                if (!recordsByCountryId[countryId]) {
                    recordsByCountryId[countryId] = [];
                    countryInfoById[countryId] = resolution.Country;
                }
                recordsByCountryId[countryId].push(record);

                if (resolution.State) {
                    var stateId = String(resolution.State.ID).toLowerCase();
                    if (!recordsByStateId[stateId]) {
                        recordsByStateId[stateId] = [];
                        stateInfoById[stateId] = resolution.State;
                    }
                    recordsByStateId[stateId].push(record);
                }
            } else {
                unmatchedRecords.push(record);
            }
        }

        // Auto-detect grouping: single country → state-level, multiple → country-level
        var countryIds = Object.keys(recordsByCountryId);
        var stateIds = Object.keys(recordsByStateId);
        var colorIdx = 0;

        if (countryIds.length <= 1 && stateIds.length > 1) {
            // State-level rendering
            for (var s = 0; s < stateIds.length; s++) {
                var sid = stateIds[s];
                var stateInfo = stateInfoById[sid];
                var stateRecords = recordsByStateId[sid];
                var color = colors[colorIdx % colors.length];
                var rendered = renderBoundaryRegion(
                    layer, stateInfo.Name, stateInfo.BoundaryGeoJSON,
                    stateRecords, color, 'state_province', config
                );
                if (!rendered) {
                    renderCircleFallback(layer, stateInfo.Name, stateRecords, color, config);
                }
                colorIdx++;
            }
        } else {
            // Country-level rendering
            for (var ci = 0; ci < countryIds.length; ci++) {
                var cid = countryIds[ci];
                var countryInfo = countryInfoById[cid];
                var countryRecords = recordsByCountryId[cid];
                var color = colors[colorIdx % colors.length];
                var rendered = renderBoundaryRegion(
                    layer, countryInfo.Name, countryInfo.BoundaryGeoJSON,
                    countryRecords, color, 'country', config
                );
                if (!rendered) {
                    renderCircleFallback(layer, countryInfo.Name, countryRecords, color, config);
                }
                colorIdx++;
            }
        }

        // Only render a fallback circle for unmatched records when no country/state regions matched;
        // averaging globally scattered unmatched points (e.g., coastal offsets) otherwise plots a stray grey dot in the ocean.
        if (unmatchedRecords.length > 0 && countryIds.length === 0 && stateIds.length === 0) {
            renderCircleFallback(layer, 'Unmatched', unmatchedRecords, UNMATCHED_COLOR, config);
        }

        fitBounds(map, bounds, config.maxZoom);
        return bounds.length;
    }

    // ================================================================
    // MapEngine Factory
    // ================================================================

    /**
     * Create a new map engine attached to a DOM container.
     *
     * @param {Object} config
     * @param {HTMLDivElement} config.container - DOM element to render into
     * @param {Object} [config.center] - Initial center {lat, lng}
     * @param {number} [config.zoom] - Initial zoom level
     * @param {string} [config.latitudeField] - Latitude field name (default '__mj_Latitude')
     * @param {string} [config.longitudeField] - Longitude field name (default '__mj_Longitude')
     * @param {Object} [config.geoResolver] - GeoDataEngine-compatible resolver with ResolvePointToLocation(). Required for choropleth (Regions) mode.
     * @param {Function} [config.getRecordId] - Returns composite PK string for a record
     * @param {Function} [config.getRecordName] - Returns display name for a record
     * @param {Function} [config.onMarkerClick] - Callback when a point marker is clicked
     * @param {Function} [config.onRegionClick] - Callback when a choropleth region or heatmap cluster is clicked
     * @param {Function} [config.onPopupRecordClick] - Callback when a record link in a popup is clicked
     * @param {Function} [config.onMoveEnd] - Callback when the map is panned/zoomed
     * @param {Function} [config.onRenderComplete] - Callback after rendering finishes
     * @param {boolean} [config.clusterMarkers] - Enable marker clustering (default true)
     * @param {number} [config.clusterRadius] - Spatial clustering radius in degrees (default 2.0)
     * @param {number} [config.maxPopupRecords] - Max records shown in popups (default 5)
     * @param {string[]} [config.colors] - Color palette for choropleth regions
     * @param {number} [config.maxZoom] - Max zoom for fitBounds (default 14)
     * @returns {Object} MapEngine instance
     */
    function createEngine(config) {
        if (!config || !config.container) {
            throw new Error('[MapCore] config.container is required');
        }

        var _config = config;
        var _records = [];
        var _mode = 'point';
        var _markerCount = 0;
        var _map = null;
        var _markerLayer = null;
        var _isRenderingPoints = false;
        var _zoomEndHandler = null;

        // Initialize the Leaflet map
        var defaultCenter = config.center || { lat: 20, lng: 0 };
        var defaultZoom = config.zoom || 2;

        _map = L.map(config.container, {
            center: [defaultCenter.lat, defaultCenter.lng],
            zoom: defaultZoom,
            zoomControl: true,
            attributionControl: false
        });

        // Compact attribution — required by OSM terms
        L.control.attribution({ prefix: false, position: 'bottomright' }).addTo(_map);

        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
            maxZoom: 18
        }).addTo(_map);

        _markerLayer = L.layerGroup().addTo(_map);

        // Set up popup click handler for record drill-through (strictly scoped to this map/popup)
        var _cleanupPopupClickHandler = setupPopupClickHandler(_map, _config, config.container);

        // Set up moveend handler for display state persistence
        if (config.onMoveEnd) {
            _map.on('moveend', function () {
                if (!_map) return;
                var center = _map.getCenter();
                config.onMoveEnd({
                    zoom: _map.getZoom(),
                    centerLat: center.lat,
                    centerLng: center.lng
                });
            });
        }

        // ---- Built-in zoom-aware clustering lifecycle ----

        function detachZoomClusterListener() {
            if (_zoomEndHandler && _map && typeof _map.off === 'function') {
                _map.off('zoomend', _zoomEndHandler);
            }
            _zoomEndHandler = null;
        }

        function syncZoomClusterListener() {
            var needsZoomCluster = Boolean(
                _map &&
                _mode === 'point' &&
                _config.clusterMarkers !== false &&
                typeof L.markerClusterGroup !== 'function'
            );
            if (needsZoomCluster && !_zoomEndHandler) {
                _zoomEndHandler = function () {
                    if (!_map || !_markerLayer || _isRenderingPoints || _mode !== 'point' || _config.clusterMarkers === false) {
                        return;
                    }
                    _isRenderingPoints = true;
                    try {
                        _markerLayer.clearLayers();
                        _markerCount = renderPointMarkers(_map, _markerLayer, _records, _config, { preserveViewport: true });
                    } finally {
                        _isRenderingPoints = false;
                    }
                };
                _map.on('zoomend', _zoomEndHandler);
            } else if (!needsZoomCluster && _zoomEndHandler) {
                detachZoomClusterListener();
            }
        }

        // ---- Render dispatcher ----

        function doRender(records, mode, options) {
            if (!_map || !_markerLayer) return;
            _markerLayer.clearLayers();
            _records = records || [];
            if (mode) _mode = mode;

            syncZoomClusterListener();

            switch (_mode) {
                case 'heatmap':
                    _markerCount = renderHeatmap(_map, _markerLayer, _records, _config);
                    break;
                case 'choropleth':
                    renderChoroplethDispatch();
                    break;
                case 'boundary':
                    _markerCount = renderBoundary(_map, _markerLayer, _records, _config);
                    break;
                case 'point':
                default:
                    _isRenderingPoints = true;
                    try {
                        _markerCount = renderPointMarkers(_map, _markerLayer, _records, _config, options);
                    } finally {
                        _isRenderingPoints = false;
                    }
                    break;
            }

            notifyRenderComplete();
        }

        function renderChoroplethDispatch() {
            if (!_config.geoResolver) {
                // No text-fallback — choropleth requires coordinate-based resolution.
                console.warn('[MapCore] Choropleth (Regions) mode requires config.geoResolver. Nothing rendered.');
                _markerCount = 0;
                return;
            }

            // GeoDataEngine is on-demand load — without this await the first
            // resolve returns empty. Loaded check avoids re-awaiting after the
            // initial parse.
            var resolver = _config.geoResolver;
            var ensureLoaded = typeof resolver.EnsureLoaded === 'function'
                ? resolver.EnsureLoaded.bind(resolver)
                : null;
            var alreadyLoaded = ensureLoaded ? resolver.Loaded === true : true;

            if (ensureLoaded && !alreadyLoaded) {
                ensureLoaded().then(function () {
                    if (!_map || !_markerLayer) return;
                    _markerCount = renderChoroplethWithGeoResolver(_map, _markerLayer, _records, _config);
                    notifyRenderComplete();
                }).catch(function (err) {
                    console.warn('[MapCore] geoResolver.EnsureLoaded() failed', err);
                    if (!_map || !_markerLayer) return;
                    _markerCount = renderChoroplethWithGeoResolver(_map, _markerLayer, _records, _config);
                    notifyRenderComplete();
                });
                return; // async — notifyRenderComplete called in the chain above
            }

            _markerCount = renderChoroplethWithGeoResolver(_map, _markerLayer, _records, _config);
        }

        function notifyRenderComplete() {
            if (_config.onRenderComplete && _map) {
                var b = _map.getBounds();
                _config.onRenderComplete({
                    mode: _mode,
                    markerCount: _markerCount,
                    bounds: {
                        north: b.getNorth(),
                        south: b.getSouth(),
                        east: b.getEast(),
                        west: b.getWest()
                    }
                });
            }
        }

        // ---- Public MapEngine API ----

        return {
            /** Render records in the given mode. Stores records/mode for re-renders. */
            render: doRender,

            /** Switch render mode and re-render with stored records. */
            setRenderMode: function (mode) {
                _mode = mode;
                doRender(_records, _mode);
            },

            /** Toggle marker clustering in point mode without resetting the current viewport. */
            setClusterMarkers: function (enabled) {
                _config.clusterMarkers = enabled === true;
                syncZoomClusterListener();
                if (_mode === 'point') {
                    doRender(_records, _mode, { preserveViewport: true });
                }
            },

            /** Fix tile rendering after visibility/size change. */
            invalidateSize: function () {
                if (_map) _map.invalidateSize();
            },

            /** Clean up Leaflet instance and layers. */
            destroy: function () {
                detachZoomClusterListener();
                if (_cleanupPopupClickHandler) {
                    _cleanupPopupClickHandler();
                    _cleanupPopupClickHandler = null;
                }
                if (_map) {
                    _map.remove();
                    _map = null;
                    _markerLayer = null;
                }
            },

            /** Get current render statistics. */
            getStats: function () {
                return { markerCount: _markerCount };
            },

            /** Access the underlying Leaflet map instance (escape hatch). */
            getMap: function () {
                return _map;
            }
        };
    }

    // ================================================================
    // Public API
    // ================================================================

    return {
        createEngine: createEngine,
        spatialCluster: spatialCluster,
        clusterPointsByPixel: clusterPointsByPixel,
        pointInPolygon: pointInPolygon,
        VERSION: '1.0.0'
    };
})();

// Support CommonJS module export for npm package consumption
if (typeof module !== 'undefined' && module.exports) {
    module.exports = MapCore;
}
