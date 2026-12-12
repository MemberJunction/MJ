import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { PivotViewPropSheetComponent } from './pivot-view-prop-sheet.component';

function makePivotEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-PIV-01',
    Name: 'Orders',
    DisplayName: 'Orders',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 100, AllowsNull: false, Sequence: 1 },
      { ID: 'F3', Name: 'Quarter', Type: 'nvarchar', Length: 20, AllowsNull: false, Sequence: 2 },
      { ID: 'F4', Name: 'Total', Type: 'decimal', AllowsNull: true, Sequence: 3 },
    ],
  });
}

describe('PivotViewPropSheetComponent (DOM)', () => {
  it('renders dimension and metric selects and emits configChange on metric update', () => {
    const fixture = renderComponentFixture(PivotViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makePivotEntity();
        c.config = { rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Total', op: 'sum' }] };
      },
    });
    expect(query(fixture, '[data-testid="pivot-row-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="pivot-column-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="pivot-op-select"]')).not.toBeNull();

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.UpdateSingleRowField('Quarter');

    expect(emitted[0]).toMatchObject({ rowFields: ['Quarter'] });
  });

  it('supports adding multi-level rows, adding metrics, and updating ShowAs / Format', () => {
    const fixture = renderComponentFixture(PivotViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makePivotEntity();
        c.config = { rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Total', op: 'sum' }] };
      },
    });
    const comp = fixture.componentInstance;
    const emitted = capture(comp.configChange);

    comp.AddNextRowField();
    expect(comp.EffectiveRowFields).toHaveLength(2);
    expect(emitted[emitted.length - 1].showSubtotals).toBe(true);

    comp.AddMetric();
    expect(comp.EffectiveMetrics).toHaveLength(2);
    expect(comp.EffectiveMetrics[1].showAs).toBe('percent_of_row');

    comp.UpdateMetricAt(0, { format: 'currency' });
    const engineVals = PivotViewPropSheetComponent.ToEngineValues(comp.config);
    expect(engineVals[0].Format).toBe('currency');
    expect(engineVals[1].ShowAs).toBe('percent_of_row');
  });

  it('P2 #17: normalizes legacy heatmapMode: "data_bars" and emits canonical cellVisualization on toggle', () => {
    const fixture = renderComponentFixture(PivotViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makePivotEntity();
        c.config = { rowFields: ['Region'], columnFields: ['Quarter'], heatmapMode: 'data_bars' };
      },
    });
    const comp = fixture.componentInstance;
    const emitted = capture(comp.configChange);

    expect(comp.EffectiveCellVisualization).toBe('databars');
    comp.UpdateCellVisualization('heatmap');
    expect(emitted).toHaveLength(1);
    expect(emitted[0].cellVisualization).toBe('heatmap');
    expect(emitted[0].heatmapMode).toBeUndefined();
  });
});
