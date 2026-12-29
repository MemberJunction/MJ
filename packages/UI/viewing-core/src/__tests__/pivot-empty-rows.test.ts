import { describe, expect, it } from 'vitest';
import { PivotAggregatorEngine } from '../projections/pivot-aggregator.engine.js';
import { ValidateTypedViewConfig } from '../types/view-config-schemas.js';

describe('Pivot view configuration and projection', () => {
  it('validates the embedded toolbar and empty-row options', () => {
    const config = { hideEmptyRows: true, hideToolbarTitle: true };
    expect(ValidateTypedViewConfig('Pivot', config).NormalizedConfig).toEqual(config);
    expect(ValidateTypedViewConfig('Pivot', { hideEmptyRows: 'yes' }).Valid).toBe(false);
  });

  it('preserves empty-row availability and zero-valued cells through the viewing adapter', () => {
    const projection = PivotAggregatorEngine.Build(
      [{ Status: 'Draft', Amount: null }, { Status: 'Paid', Amount: 0 }],
      { RowFields: ['Status'], ColumnFields: [], Values: [{ Field: 'Amount', Op: 'sum', Label: 'Revenue' }], HideEmptyRows: true },
    );
    expect(projection.HasEmptyRows).toBe(true);
    expect(projection.Rows.map((row) => row.Key)).toEqual(['Paid']);
    expect(projection.Rows[0]?.RowTotals.Revenue).toBe(0);
    expect(projection.GrandTotals.Revenue).toBe(0);
  });
});
