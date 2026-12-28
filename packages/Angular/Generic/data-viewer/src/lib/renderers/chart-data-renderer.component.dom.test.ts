import { TestBed } from '@angular/core/testing';
import type { ChartViewConfigSpec, IDatasetSchema } from '@memberjunction/display-core';
import { MJComboChartComponent } from '@memberjunction/ng-charts';
import { describe, expect, it, vi } from 'vitest';
import { ChartDataRendererComponent } from './chart-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

const SALES_SCHEMA: IDatasetSchema = {
  Name: 'Sales',
  Fields: [
    { Name: 'Region', DisplayName: 'Region', DataType: 'string' },
    { Name: 'TotalGross', DisplayName: 'Sales receipts', DataType: 'number' },
    { Name: 'Ratio', DisplayName: 'Order share', DataType: 'number', Format: { Kind: 'percent' } },
  ],
};

const SALES_ROWS = [
  { Region: 'East', TotalGross: 326_000, Ratio: 0.25 },
  { Region: 'West', TotalGross: 978_000, Ratio: 0.75 },
];

describe('ChartDataRendererComponent (DOM)', () => {
  it('mounts and renders Chart view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [ChartDataRendererComponent] });
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Chart';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Chart');
    expect(fixture.nativeElement.querySelector('mj-bar-chart, mj-donut-chart, mj-area-chart, mj-combo-chart, mj-scatter-chart, .mj-chart-empty')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [ChartDataRendererComponent] });
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });

  it('drills into literal Other but ignores the identically named synthetic overflow', () => {
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    const config: ChartViewConfigSpec = {
      chartType: 'bar', categoryField: 'Region', valueField: 'Sales', op: 'sum',
      maxCategories: 1, sortBy: 'value_desc', groupOther: true,
    };
    fixture.componentRef.setInput('Schema', {
      Name: 'Sales',
      Fields: [
        { Name: 'Region', DisplayName: 'Region', DataType: 'string' },
        { Name: 'Sales', DisplayName: 'Sales', DataType: 'number' },
      ],
    } satisfies IDatasetSchema);
    fixture.componentRef.setInput('Data', [
      { Region: 'Other', Sales: 500 }, { Region: 'North', Sales: 100 }, { Region: 'South', Sales: 200 },
    ]);
    fixture.componentRef.setInput('Config', config);
    const drill = vi.fn();
    fixture.componentInstance.DrilldownRequested.subscribe(drill);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const bars = host.querySelectorAll('.mj-chart-bar[data-category="Other"]');
    expect(bars).toHaveLength(2);
    expect(bars[0]!.getAttribute('aria-label')).toContain('500');
    expect(bars[1]!.getAttribute('aria-label')).toContain('300');
    bars[0]!.dispatchEvent(new MouseEvent('click'));
    expect(drill).toHaveBeenCalledWith(expect.objectContaining({
      Filters: [expect.objectContaining({ Field: 'Region', Value: 'Other' })],
    }));
    bars[1]!.dispatchEvent(new MouseEvent('click'));
    expect(drill).toHaveBeenCalledTimes(1);
  });

  it('preserves source field formatting and raw identities through the combo projection', () => {
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    const config: ChartViewConfigSpec = {
      chartType: 'combo', categoryField: 'Region', valueField: 'TotalGross', secondaryValueField: 'Ratio',
      legendPosition: 'top', hideSummaryVisually: true, showPeakCallouts: false,
      referenceLine: { value: 0.5, axis: 'right', label: 'Goal' },
    };
    fixture.componentRef.setInput('Schema', SALES_SCHEMA);
    fixture.componentRef.setInput('Data', SALES_ROWS);
    fixture.componentRef.setInput('Config', config);
    fixture.detectChanges();

    const combo = fixture.debugElement
      .query((element) => element.providerTokens.includes(MJComboChartComponent))
      .injector.get(MJComboChartComponent);
    const host: HTMLElement = fixture.nativeElement;
    expect(combo.Controller?.Config).toMatchObject({
      legendPosition: 'top', showPeakCallouts: false, referenceLine: config.referenceLine,
    });
    expect(host.querySelector('[data-mj-summary].mj-a11y-sr-only')).not.toBeNull();
    expect(host.querySelector('[data-series-toggle="TotalGross"]')?.textContent).toContain('Sales receipts');
    expect(host.querySelector('.mj-chart-bar[data-series="TotalGross"]')?.getAttribute('aria-label')).toContain('$326K');
    expect(host.querySelector('.mj-chart-combo-dot')?.getAttribute('aria-label')).toContain('25%');

    fixture.componentRef.setInput('Config', { ...config, valueFormat: 'compact', secondaryValueFormat: 'currency' });
    fixture.detectChanges();
    expect(combo.ValueFormatter(326_000)).toBe('326K');
    expect(combo.SecondaryValueFormatter(368)).toBe('$368');
  });
});
