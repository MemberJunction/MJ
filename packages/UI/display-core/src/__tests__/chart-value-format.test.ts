import { describe, expect, it } from 'vitest';
import { ChartSeriesEngine } from '../engines/chart-series.engine.js';
import type { IDatasetSchema } from '../types/dataset-schema.js';
import { ValidateTypedDisplayConfig } from '../types/view-type-config-schemas.js';

const schema: IDatasetSchema = {
  Name: 'Sales',
  Fields: [
    { Name: 'Sales', DisplayName: 'Sales', DataType: 'number', Format: { Kind: 'currency' } },
    { Name: 'RevenueShare', DisplayName: 'Revenue share', DataType: 'number', Format: { Kind: 'percent', Scale: 'fraction' } },
    { Name: 'Growth', DisplayName: 'Growth', DataType: 'number', Format: { Kind: 'percent', Scale: 'whole' } },
    { Name: 'Net', DisplayName: 'Net sales', DataType: 'number', Format: { Kind: 'currency', CurrencyCode: 'EUR' } },
  ],
};

describe('ChartSeriesEngine.BuildChartValueFormatter', () => {
  it('infers monetary fields without a schema and preserves significant digits in compact amounts', () => {
    for (const field of ['Currency', 'NetRevenue', 'UnitPrice', 'Amount', 'AvgTicket', 'TotalGross', 'Cost', 'AnnualDues']) {
      const format = ChartSeriesEngine.BuildChartValueFormatter(undefined, field);
      expect([0, 368, 326_000, 3_160_000].map(format), field).toEqual(['$0', '$368', '$326K', '$3.16M']);
    }
  });

  it('uses schema formats ahead of field names and keeps a consistent percent scale across ticks', () => {
    const currency = ChartSeriesEngine.BuildChartValueFormatter(undefined, 'Sales', schema);
    const fraction = ChartSeriesEngine.BuildChartValueFormatter(undefined, 'RevenueShare', schema);
    const whole = ChartSeriesEngine.BuildChartValueFormatter(undefined, 'Growth', schema);
    expect(currency(891_000)).toBe('$891K');
    expect(ChartSeriesEngine.BuildChartValueFormatter(undefined, 'Net', schema)(120_000)).toBe('€120K');
    expect([0, 0.01, 0.25, 1].map(fraction)).toEqual(['0%', '1%', '25%', '100%']);
    expect([0, 1, 25, 100].map(whole)).toEqual(['0%', '1%', '25%', '100%']);
  });

  it('honors persisted format overrides before schema hints or implicit defaults', () => {
    expect(ChartSeriesEngine.BuildChartValueFormatter('currency', 'Growth', schema)(100)).toBe('$100');
    expect(ChartSeriesEngine.BuildChartValueFormatter('percent', 'Sales', schema)(0.25)).toBe('25%');
    expect(ChartSeriesEngine.BuildChartValueFormatter('compact', 'Sales', schema)(326_000)).toBe('326K');
    expect(ChartSeriesEngine.BuildChartValueFormatter('integer', 'Amount')(42.9)).toBe('43');
    expect(ChartSeriesEngine.BuildChartValueFormatter(undefined, 'Quantity')(368)).toBe('368');
  });
});

describe('ChartSeriesEngine.SeriesDisplayName', () => {
  it('prefers schema labels, preserves friendly text and separates acronym boundaries', () => {
    expect(ChartSeriesEngine.SeriesDisplayName('Net', schema)).toBe('Net sales');
    expect(ChartSeriesEngine.SeriesDisplayName('USDRevenue')).toBe('USD Revenue');
    expect(ChartSeriesEngine.SeriesDisplayName('AVG(UnitPrice)')).toBe('Avg Unit Price');
    expect(ChartSeriesEngine.SeriesDisplayName('Gross receipts (USD)')).toBe('Gross receipts (USD)');
  });
});

describe('Persisted combination chart configuration', () => {
  it('preserves top legends, secondary formats, benchmarks, peak and summary flags', () => {
    const config = {
      chartType: 'combo', legendPosition: 'top', valueFormat: 'currency', secondaryValueFormat: 'percent',
      referenceLine: { value: 0, axis: 'right', label: 'Target' }, showPeakCallouts: false, hideSummaryVisually: true,
    };
    const result = ValidateTypedDisplayConfig('Chart', config);
    expect(result.Errors).toEqual([]);
    expect(result.NormalizedConfig).toEqual(config);
  });

  it('rejects malformed benchmark values, axes, labels and unsupported display options', () => {
    for (const referenceLine of [null, {}, { value: '4' }, { value: Infinity }, { value: 0, axis: 'up' }, { value: 0, label: 2 }]) {
      expect(ValidateTypedDisplayConfig('Chart', { referenceLine }).Valid).toBe(false);
    }
    const invalid = { legendPosition: 'middle', secondaryValueFormat: 'dollars', showPeakCallouts: 'false', hideSummaryVisually: 1 };
    expect(ValidateTypedDisplayConfig('Chart', invalid).Errors).toHaveLength(4);
  });
});

describe('ChartSeriesEngine worksheet observations and raw data', () => {
  const records = [
    { Month: 'Mar', Total: -50 },
    { Month: 'Feb', Total: 15 },
    { Month: 'Jan', Total: 22 },
    { Month: 'Feb', Total: 20 },
  ];

  it('keeps ordinal input separate from raw record aggregation and validates ordered fields', () => {
    const raw = ChartSeriesEngine.Build(records, {
      ChartType: 'bar', CategoryField: 'Month', ValueField: 'Total', Op: 'sum',
    });
    expect(raw.Categories).toEqual(['Feb', 'Jan', 'Mar']);
    expect(raw.Series[0]?.Data).toEqual([35, 22, -50]);
    const ordered = ChartSeriesEngine.Build(records, {
      ChartType: 'line', CategoryField: 'Month', OrderedSeries: [{ Name: 'Sales', Field: 'Total' }],
    });
    expect(ordered.Categories).toEqual(['Mar', 'Feb', 'Jan', 'Feb']);
    expect(ordered.Series[0]?.Data).toEqual([-50, 15, 22, 20]);
    const denied = ChartSeriesEngine.Build(records, {
      ChartType: 'line', CategoryField: 'Month', OrderedSeries: [{ Name: 'Sales', Field: 'Total' }],
    }, null, new Set(['total']));
    expect(denied.RestrictedByFls).toBe(true);
    expect(denied.Series).toEqual([]);
  });

  it('preserves the saved top category limit without a synthetic bucket when grouping is disabled', () => {
    const projection = ChartSeriesEngine.Build(records, {
      ChartType: 'combo', CategoryField: 'Month', ValueField: 'Total', Op: 'sum',
      SecondaryValueField: 'Total', SecondaryOp: 'avg', SortBy: 'value_desc', MaxCategories: 1, GroupOther: false,
    });
    expect(projection.Categories).toEqual(['Feb']);
    expect(projection.Series.map(series => series.Data)).toEqual([[35], [17.5]]);
    expect(projection.OverflowCategoryIndex).toBe(-1);
  });

  it('prefers explicit formats over numeric metadata and applies inference to whole names only', () => {
    const fields: IDatasetSchema = {
      Name: 'Sales',
      Fields: [
        { Name: 'TicketsClosed', DisplayName: 'Closed', DataType: 'number', Format: { Kind: 'integer' } },
        { Name: 'NetRevenue', DisplayName: 'Revenue', DataType: 'number', Format: { Kind: 'decimal' } },
      ],
    };
    expect(ChartSeriesEngine.BuildChartValueFormatter(undefined, 'TicketsClosed', fields)(42)).toBe('42');
    expect(ChartSeriesEngine.BuildChartValueFormatter(undefined, 'NetRevenue', fields)(1245.25)).toBe('1,245.25');
    expect(ChartSeriesEngine.BuildChartValueFormatter('currency', 'NetRevenue', fields)(42)).toBe('$42');
    for (const name of ['TicketsClosed', 'CostCenter', 'GrossMargin', 'RevenueCount']) {
      expect(ChartSeriesEngine.BuildChartValueFormatter(undefined, name)(42)).toBe('42');
    }
  });
});
