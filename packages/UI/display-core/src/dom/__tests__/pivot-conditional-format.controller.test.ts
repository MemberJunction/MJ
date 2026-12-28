// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { MJPivotController } from '../pivot.controller.js';

const COMPETITION_RECORDS = [
  { Style: 'Cheddar', Award: 'Gold', Entries: 12 },
  { Style: 'Cheddar', Award: 'Silver', Entries: 8 },
  { Style: 'Cheddar', Award: 'Bronze', Entries: 5 },
  { Style: 'Cheddar', Award: 'None', Entries: 3 },
  { Style: 'Brie', Award: 'Gold', Entries: 2 },
  { Style: 'Brie', Award: 'Silver', Entries: 10 },
  { Style: 'Brie', Award: 'Bronze', Entries: 6 },
  { Style: 'Brie', Award: 'None', Entries: 1 },
];

describe('MJPivotController Conditional Formatting (L1)', () => {
  it('applies distinct semantic tones per column with header accents and medal icons in databars mode', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJPivotController({
      Container: host,
      Records: COMPETITION_RECORDS,
      Config: {
        rowFields: ['Style'],
        columnFields: ['Award'],
        values: [{ field: 'Entries', op: 'sum', label: 'Entries' }],
        cellVisualization: 'databars',
        colorByColumn: true,
        iconSet: 'medals',
      },
      AriaLabel: 'Competition Entries',
    });

    const goldHeader = host.querySelector('th[data-mj-pivot-col-tone="warning"]');
    const silverHeader = host.querySelector('th[data-mj-pivot-col-tone="info"]');
    const bronzeHeader = host.querySelector('th[data-mj-pivot-col-tone="accent-3"]');
    const noneHeader = host.querySelector('th[data-mj-pivot-col-tone="neutral"]');
    expect(goldHeader).not.toBeNull();
    expect(silverHeader).not.toBeNull();
    expect(bronzeHeader).not.toBeNull();
    expect(noneHeader).not.toBeNull();

    const goldBar = host.querySelector('td[data-col-key="Gold"] .mj-pivot-databar-bg');
    expect(goldBar?.getAttribute('data-mj-pivot-tone')).toBe('warning');

    const goldIcon = host.querySelector('td[data-col-key="Gold"] i[data-mj-pivot-icon="true"]');
    expect(goldIcon?.className).toContain('fa-trophy');
    expect(goldIcon?.getAttribute('data-mj-pivot-tone')).toBe('warning');

    // None column omits medal icons
    const noneIcon = host.querySelector('td[data-col-key="None"] i[data-mj-pivot-icon="true"]');
    expect(noneIcon).toBeNull();

    ctrl.Destroy();
    host.remove();
  });

  it('renders custom valueRanges tones, icons, tooltips, and heatmap heat-pct CSS variables', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJPivotController({
      Container: host,
      Records: COMPETITION_RECORDS,
      Config: {
        rowFields: ['Style'],
        columnFields: ['Award'],
        values: [{ field: 'Entries', op: 'sum', label: 'Entries' }],
        cellVisualization: 'heatmap',
        colorScale: 'traffic-light',
        valueRanges: [
          { min: 10, tone: 'success', icon: 'fa-solid fa-fire', label: 'Hot Category', applyTo: 'both' },
          { max: 2, tone: 'danger', icon: 'fa-solid fa-triangle-exclamation', label: 'Needs Entries', applyTo: 'both' },
        ],
      },
    });

    const heatCells = host.querySelectorAll('td.mj-pivot-cell--heatmap');
    expect(heatCells.length).toBeGreaterThan(0);

    const hotCell = host.querySelector('td[data-col-key="Gold"][data-mj-pivot-tone="success"]') as HTMLElement | null;
    expect(hotCell).not.toBeNull();
    expect(hotCell?.style.getPropertyValue('--mj-pivot-heat-pct')).toMatch(/^\d+%$/);
    expect(hotCell?.title).toContain('Hot Category');
    expect(hotCell?.querySelector('i.fa-fire')).not.toBeNull();

    const lowCell = host.querySelector('td[data-col-key="None"][data-mj-pivot-tone="danger"]') as HTMLElement | null;
    expect(lowCell).not.toBeNull();
    expect(lowCell?.querySelector('i.fa-triangle-exclamation')).not.toBeNull();

    ctrl.Destroy();
    host.remove();
  });

  it('renders range icons cleanly even in Plain visualization mode when iconSet is active', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJPivotController({
      Container: host,
      Records: COMPETITION_RECORDS,
      Config: {
        rowFields: ['Style'],
        columnFields: ['Award'],
        values: [{ field: 'Entries', op: 'sum', label: 'Entries' }],
        cellVisualization: 'none',
        iconSet: 'arrows',
        iconPosition: 'end',
      },
    });

    const icons = host.querySelectorAll('td i[data-mj-pivot-icon="true"]');
    expect(icons.length).toBeGreaterThan(0);

    const firstCellContent = host.querySelector('td .mj-pivot-cell-content');
    const children = Array.from(firstCellContent?.children ?? []);
    const valueIdx = children.findIndex((c) => c.classList.contains('mj-pivot-cell-value'));
    const iconIdx = children.findIndex((c) => c.classList.contains('mj-pivot-cell-icon'));
    expect(iconIdx).toBeGreaterThan(valueIdx);

    ctrl.Destroy();
    host.remove();
  });
});
