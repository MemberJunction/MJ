// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MJChartController } from '../chart.controller.js';
import { MJClusterScatterController } from '../cluster-scatter.controller.js';
import { MJGridController } from '../grid.controller.js';

function makeHost(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

function parseTranslate(transform: string | null): { x: number; y: number } {
  const match = /translate\(([-0-9.]+),\s*([-0-9.]+)\)/.exec(transform ?? '');
  if (!match) return { x: NaN, y: NaN };
  return { x: Number(match[1]), y: Number(match[2]) };
}

describe('MJClusterScatterController polish & WCAG 2.1 AA regression tests', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const fiveClusterRecords = [
    // Cluster 0 & 1 intentionally share very close centroids to exercise badge collision separation
    { ID: 'q1', Name: 'Revenue YoY', X: 10, Y: 10, ClusterID: 0 },
    { ID: 'q2', Name: 'Margin Summary', X: 11, Y: 10.5, ClusterID: 0 },
    { ID: 'q3', Name: 'ARR Breakdown', X: 10.5, Y: 11, ClusterID: 0 },
    { ID: 'q4', Name: 'Member Roster', X: 10.2, Y: 10.4, ClusterID: 1 },
    { ID: 'q5', Name: 'Org Directory', X: 11.2, Y: 10.8, ClusterID: 1 },
    { ID: 'q6', Name: 'Chapter List', X: 10.8, Y: 11.2, ClusterID: 1 },
    { ID: 'q7', Name: 'Active Users', X: 50, Y: 40, ClusterID: 2 },
    { ID: 'q8', Name: 'Session Depth', X: 52, Y: 42, ClusterID: 2 },
    { ID: 'q9', Name: 'Retention Curve', X: 51, Y: 44, ClusterID: 2 },
    { ID: 'q10', Name: 'Ops Forecast', X: 80, Y: 20, ClusterID: 3 },
    { ID: 'q11', Name: 'Pipeline Health', X: 82, Y: 22, ClusterID: 3 },
    { ID: 'q12', Name: 'Capacity Plan', X: 81, Y: 24, ClusterID: 3 },
    { ID: 'q13', Name: 'Sonar Models', X: 30, Y: 80, ClusterID: 4 },
    { ID: 'q14', Name: 'Churn Predictor', X: 32, Y: 82, ClusterID: 4 },
    { ID: 'q15', Name: 'Lead Scoring', X: 31, Y: 84, ClusterID: 4 },
  ];

  const cachedLabels = {
    fingerprint: 'five-clusters',
    updatedAt: '2026-12-24T00:00:00Z',
    labels: [
      { clusterId: 0, label: 'Business Performance and Analytics' },
      { clusterId: 1, label: 'Member and Organization Directory' },
      { clusterId: 2, label: 'Engagement and Usage Metrics' },
      { clusterId: 3, label: 'Operational Reports and Forecasting' },
      { clusterId: 4, label: 'Predictive Studio and Sonar Queries' },
    ],
  };

  it('paints semantic cluster badges AFTER scatter points in SVG DOM order and resolves overlapping badge collisions', () => {
    const host = makeHost();
    const ctrl = new MJClusterScatterController({
      Container: host,
      Records: fiveClusterRecords,
      Config: { cachedLabels },
      AriaLabel: 'Queries cluster scatter',
    });

    const zoomLayer = host.querySelector('.mj-cluster-zoom-layer')!;
    const layerChildren = Array.from(zoomLayer.children);
    const pointsIdx = layerChildren.findIndex((el) => el.classList.contains('mj-cluster-points'));
    const badgesIdx = layerChildren.findIndex((el) => el.classList.contains('mj-cluster-badges'));

    expect(pointsIdx).toBeGreaterThan(-1);
    expect(badgesIdx).toBeGreaterThan(pointsIdx);

    const badges = Array.from(host.querySelectorAll<SVGGElement>('[data-testid="cluster-semantic-badge"]'));
    expect(badges.length).toBe(5);

    const boxes = badges.map((b) => {
      const { x, y } = parseTranslate(b.getAttribute('transform'));
      const width = Number(b.querySelector('rect')?.getAttribute('width') ?? 0);
      const height = Number(b.querySelector('rect')?.getAttribute('height') ?? 20);
      return { x, y, width, height };
    });

    // Verify no two badges overlap in both X and Y
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const xOverlap = Math.abs(a.x - b.x) < (a.width + b.width) / 2;
        const yOverlap = Math.abs(a.y - b.y) < (a.height + b.height) / 2;
        expect(xOverlap && yOverlap).toBe(false);
      }
    }

    // Verify <title> preserves full text on every badge
    expect(badges[0]!.querySelector('title')?.textContent).toBe('Business Performance and Analytics (3)');

    // Clicking a badge selects that cluster
    let selectedCluster: number | null = null;
    ctrl.On('AfterClusterSelect', (e) => {
      selectedCluster = e.ClusterId;
    });
    badges[2]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(selectedCluster).toBe(2);

    ctrl.Destroy();
  });

  it('renders per-cluster SVG shapes in the legend matching scatter marker shapes deterministically', () => {
    const host = makeHost();
    const ctrl = new MJClusterScatterController({
      Container: host,
      Records: fiveClusterRecords,
      Config: { cachedLabels },
      AriaLabel: 'Queries cluster scatter',
    });

    const legendButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-mj-cluster-legend] [data-mj-select-cluster]'));
    expect(legendButtons.length).toBe(5);

    for (const btn of legendButtons) {
      const cid = btn.getAttribute('data-mj-select-cluster')!;
      const legendShapePath = btn.querySelector<SVGPathElement>('svg.mj-cluster-legend-shape path');
      expect(legendShapePath).not.toBeNull();
      const legendShape = legendShapePath!.getAttribute('data-cluster-shape');
      const legendFill = legendShapePath!.getAttribute('fill');

      const matchingPoint = host.querySelector<SVGPathElement>(`.data-point[data-cluster-id="${cid}"]`);
      expect(matchingPoint).not.toBeNull();
      expect(legendShape).toBe(matchingPoint!.getAttribute('data-cluster-shape'));
      expect(legendFill).toBe(matchingPoint!.getAttribute('fill'));
    }

    // Verify all 5 distinct shape indices 0..4 are represented
    const legendShapes = legendButtons.map((b) => b.querySelector('svg.mj-cluster-legend-shape path')?.getAttribute('data-cluster-shape'));
    expect(legendShapes).toEqual(['0', '1', '2', '3', '4']);

    // Hiding cluster 0 preserves cluster 1..4 shape assignments deterministically
    ctrl.ToggleCluster(0);
    const remainingPointC1 = host.querySelector<SVGPathElement>('.data-point[data-cluster-id="1"]');
    expect(remainingPointC1?.getAttribute('data-cluster-shape')).toBe('1');

    ctrl.Destroy();
  });

  it('declutters top A11y strip while preserving WCAG 2.1 AA aria-describedby, legend selection, and standalone View as table', () => {
    const host = makeHost();
    const ctrl = new MJClusterScatterController({
      Container: host,
      Records: fiveClusterRecords,
      Config: { cachedLabels },
      AriaLabel: 'Queries cluster scatter',
    });

    // Root aria-describedby still resolves to the generated summary (T1), visually hidden via .mj-a11y-sr-only
    const root = host.querySelector<HTMLElement>('[data-mj-display="cluster"]')!;
    const summaryId = root.getAttribute('aria-describedby');
    expect(summaryId).toBeTruthy();
    const summaryEl = host.querySelector<HTMLElement>(`#${summaryId}`)!;
    expect(summaryEl).not.toBeNull();
    expect(summaryEl.classList.contains('mj-a11y-sr-only')).toBe(true);
    expect(summaryEl.textContent).toContain('5 cluster(s) across 15 point(s)');

    // No duplicate Select <Cluster> buttons in top bar — they live directly on the bottom-left legend
    const bar = host.querySelector<HTMLElement>('[data-mj-a11y-bar="true"]')!;
    expect(bar.querySelectorAll('[data-mj-select-cluster]').length).toBe(0);
    expect(bar.querySelector('[data-mj-table-toggle="true"]')).not.toBeNull();

    // Clicking a legend button selects the cluster and updates aria-pressed & hull .is-selected
    const legendBtn1 = host.querySelector<HTMLButtonElement>('[data-mj-cluster-legend] [data-mj-select-cluster="1"]')!;
    expect(legendBtn1.getAttribute('aria-label')).toBe('Select Member and Organization Directory (3)');
    expect(legendBtn1.getAttribute('aria-pressed')).toBe('false');
    legendBtn1.click();
    expect(legendBtn1.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-cluster-hull="1"]')?.classList.contains('is-selected')).toBe(true);

    // Legend also keeps an accessible visibility toggle per cluster (H2)
    const visBtn1 = host.querySelector<HTMLButtonElement>('[data-mj-cluster-legend] [data-category-toggle="1"]')!;
    expect(visBtn1).not.toBeNull();
    expect(visBtn1.getAttribute('aria-pressed')).toBe('true');
    expect(visBtn1.getAttribute('aria-label')).toBe('Show Member and Organization Directory');
    visBtn1.click();
    const visBtn1Hidden = host.querySelector<HTMLButtonElement>('[data-mj-cluster-legend] [data-category-toggle="1"]')!;
    expect(visBtn1Hidden.getAttribute('aria-pressed')).toBe('false');
    expect(visBtn1Hidden.getAttribute('aria-label')).toBe('Show Member and Organization Directory');
    expect(host.querySelectorAll('.data-point[data-cluster-id="1"]').length).toBe(0);
    visBtn1Hidden.click();
    expect(host.querySelectorAll('.data-point[data-cluster-id="1"]').length).toBe(3);

    // When HideTableToggle is true (hosted inside Data Explorer, D1), table toggle is omitted and bar collapses to sr-only
    ctrl.HideTableToggle = true;
    const hiddenBar = host.querySelector<HTMLElement>('[data-mj-a11y-bar="true"]')!;
    expect(hiddenBar.classList.contains('mj-a11y-sr-only')).toBe(true);
    expect(host.querySelector('[data-mj-table-toggle="true"]')).toBeNull();
    // Summary remains in DOM and bound via aria-describedby
    const updatedSummaryId = root.getAttribute('aria-describedby');
    expect(host.querySelector(`#${updatedSummaryId}`)?.textContent).toContain('5 cluster(s)');

    ctrl.Destroy();
  });

  it('passes the specifically clicked point record (not the first cluster member) into RenderClusterCard', () => {
    const host = makeHost();
    let renderedCardId: string | null = null;
    const ctrl = new MJClusterScatterController({
      Container: host,
      Records: fiveClusterRecords,
      AriaLabel: 'Queries cluster scatter',
      Slots: {
        RenderClusterCard: (container, record) => {
          renderedCardId = String(record['ID'] ?? '');
          container.textContent = String(record['Name'] ?? '');
        },
      },
    });

    ctrl.SelectClusterPoint(0, 'q3', false);
    expect(renderedCardId).toBe('q3');
    expect(host.querySelector('[data-mj-slot="cluster-card"]')?.textContent).toBe('ARR Breakdown');

    // Selecting a different cluster via legend/badge must NOT render the stale point from cluster 0 (M1) and clears cross-cluster SelectedKeys (L-8)
    ctrl.SelectClusterPoint(2, null, false);
    expect(renderedCardId).toBe('q7');
    expect(host.querySelector('[data-mj-slot="cluster-card"]')?.textContent).toBe('Active Users');
    expect(ctrl.SelectedKeys).toEqual([]);

    // Selecting a hidden cluster still resolves a record from THAT cluster, never records[0] from cluster 0 (M-2)
    ctrl.ToggleCluster(1);
    ctrl.SelectClusterPoint(1, null, false);
    expect(renderedCardId).toBe('q4');
    expect(host.querySelector('[data-mj-slot="cluster-card"]')?.textContent).toBe('Member Roster');

    ctrl.Destroy();
  });

  it('ensures grid links inherit cell typography and SVG chart/cluster marks suppress mouse-click focus outlines', () => {
    const stylesDir = resolve(process.cwd(), 'styles/widgets');
    const dataGridCss = readFileSync(resolve(stylesDir, 'data-grid.css'), 'utf8');
    const chartsCss = readFileSync(resolve(stylesDir, 'charts.css'), 'utf8');
    const baseCss = readFileSync(resolve(stylesDir, 'base.css'), 'utf8');

    expect(dataGridCss).toMatch(/\.mj-grid-cell-link,[\s\S]*?\.mj-display-grid \.ag-cell a\.mj-grid-cell-link\s*\{[\s\S]*?font-size:\s*inherit;[\s\S]*?font-family:\s*inherit;[\s\S]*?line-height:\s*inherit;/);
    expect(chartsCss).toMatch(/\.mj-chart-mark:focus:not\(:focus-visible\),[\s\S]*?\.mj-chart-slice:focus:not\(:focus-visible\)\s*\{[\s\S]*?outline:\s*none;/);
    expect(chartsCss).toContain('.mj-chart-mark:focus-visible');
    expect(baseCss).toContain(':focus:not(:focus-visible)');
    expect(baseCss).toMatch(/\.mj-a11y-sr-only\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?width:\s*1px;[\s\S]*?height:\s*1px;/);
  });

  it('MJChartController omits dead no-op zoom buttons and native <svg><title> hover tooltip while preserving WCAG aria-label & aria-describedby', () => {
    const host = makeHost();
    const chart = new MJChartController({
      Container: host,
      Records: [
        { ID: '1', Month: 'Jan', Revenue: 120 },
        { ID: '2', Month: 'Feb', Revenue: 180 },
      ],
      Config: { chartType: 'bar', categoryField: 'Month', valueField: 'Revenue' },
      AriaLabel: 'Order Revenue',
    });

    expect(host.querySelector('[data-mj-chart-zoom-in]')).toBeNull();
    expect(host.querySelector('[data-mj-chart-zoom-out]')).toBeNull();
    expect(host.querySelector('[data-mj-chart-zoom-reset]')).toBeNull();
    expect(host.querySelector('svg title')).toBeNull();

    const svg = host.querySelector('svg[role="img"]');
    expect(svg?.getAttribute('aria-label')).toBe('Order Revenue (bar chart)');
    expect(svg?.querySelector('desc')?.textContent).toContain('2 records');

    const root = host.querySelector<HTMLElement>('[data-mj-display="chart"]');
    const descId = root?.getAttribute('aria-describedby');
    expect(descId).toBeTruthy();
    expect(host.querySelector(`#${descId}`)?.textContent).toContain('Order Revenue');

    chart.Destroy();
  });

  it('MJGridController preserves scroll position on in-place data refresh and resets on sort/filter change', () => {
    const host = makeHost();
    const initialRows = Array.from({ length: 10 }, (_, i) => ({ ID: `r${i}`, Name: `Item ${i}`, Amount: i * 10 }));
    const grid = new MJGridController({
      Container: host,
      Records: initialRows,
      AriaLabel: 'Orders grid',
    });

    const scrollBefore = host.querySelector<HTMLElement>('.mj-grid-table-scroll')!;
    expect(scrollBefore).not.toBeNull();
    scrollBefore.scrollTop = 240;

    // In-place data update (same columns, sort, filter, schema) preserves scrollTop
    grid.Records = initialRows.map((r) => (r.ID === 'r2' ? { ...r, Amount: 999 } : r));
    expect(host.querySelector<HTMLElement>('.mj-grid-table-scroll')?.scrollTop).toBe(240);

    // Explicit sort change resets scrollTop to 0
    grid.SetSort('Amount', 'desc');
    expect(host.querySelector<HTMLElement>('.mj-grid-table-scroll')?.scrollTop).toBe(0);

    // Explicit quick-filter change resets scrollTop to 0
    host.querySelector<HTMLElement>('.mj-grid-table-scroll')!.scrollTop = 180;
    grid.SetQuickFilter('Item 5');
    expect(host.querySelector<HTMLElement>('.mj-grid-table-scroll')?.scrollTop).toBe(0);

    grid.Destroy();
  });
});
