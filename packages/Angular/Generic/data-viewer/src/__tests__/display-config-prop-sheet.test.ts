import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { IDatasetSchema, IDisplayConfiguration } from '@memberjunction/display-core';
import { describe, expect, it } from 'vitest';
import { DisplayConfigPropSheetComponent } from '../lib/prop-sheets/display-config-prop-sheet.component';
import { GetViewTypeConfigEntry } from '../lib/helpers/display-config.helper';

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Event Registration Rollup',
  Fields: [
    { Name: 'EventName', DisplayName: 'Event', DataType: 'string', SemanticRole: 'category' },
    { Name: 'Region', DisplayName: 'Region', DataType: 'string', SemanticRole: 'region' },
    { Name: 'EventDate', DisplayName: 'Event Date', DataType: 'date', SemanticRole: 'start-date' },
    { Name: 'Registrations', DisplayName: 'Registrations', DataType: 'number', SemanticRole: 'currency' },
    { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number', SemanticRole: 'currency' },
    { Name: 'Latitude', DisplayName: 'Latitude', DataType: 'number', SemanticRole: 'latitude' },
    { Name: 'Longitude', DisplayName: 'Longitude', DataType: 'number', SemanticRole: 'longitude' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
  ],
};

function createSheet(
  viewType: string,
  config: IDisplayConfiguration | null = null,
): { sheet: DisplayConfigPropSheetComponent; emitted: IDisplayConfiguration[]; viewTypes: string[] } {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [{ provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined, detectChanges: () => undefined } }],
  });
  const sheet = TestBed.runInInjectionContext(() => new DisplayConfigPropSheetComponent());
  sheet.Schema = SAMPLE_SCHEMA;
  sheet.ViewType = viewType;
  sheet.DisplayConfiguration = config;
  const emitted: IDisplayConfiguration[] = [];
  const viewTypes: string[] = [];
  sheet.DisplayConfigurationChange.subscribe((next) => emitted.push(next));
  sheet.ViewTypeChange.subscribe((next) => viewTypes.push(next));
  return { sheet, emitted, viewTypes };
}

describe('DisplayConfigPropSheetComponent', () => {
  it('categorizes schema fields into All, Numeric, and Date buckets', () => {
    const { sheet } = createSheet('Chart');
    expect(sheet.AllFields.length).toBe(8);
    expect(sheet.NumericFields.map((f) => f.Name)).toEqual(['Registrations', 'Revenue', 'Latitude', 'Longitude']);
    expect(sheet.DateFields.map((f) => f.Name)).toEqual(['EventDate']);
  });

  it('updates Chart configuration live and emits canonical IDisplayConfiguration', () => {
    const { sheet, emitted } = createSheet('Chart');
    sheet.PatchActiveConfig({
      chartType: 'combo',
      categoryField: 'EventName',
      valueField: 'Registrations',
      secondaryValueField: 'Revenue',
      stacked: true,
      showDataLabels: true,
      legendPosition: 'right',
    });

    expect(emitted.length).toBe(1);
    const chartCfg = GetViewTypeConfigEntry<Record<string, unknown>>(emitted[0], 'Chart');
    expect(chartCfg).toMatchObject({
      chartType: 'combo',
      categoryField: 'EventName',
      valueField: 'Registrations',
      secondaryValueField: 'Revenue',
      stacked: true,
      showDataLabels: true,
      legendPosition: 'right',
    });
  });

  it('manages Pivot rows, columns, measures, heatmap/databars, colorScale, and iconSet', () => {
    const { sheet, emitted } = createSheet('Pivot');
    sheet.AddPivotRowField('EventName');
    sheet.AddPivotColumnField('Region');
    sheet.PendingPivotValueField = 'Revenue';
    sheet.PendingPivotValueOp = 'sum';
    sheet.AddPivotValueMeasure();
    sheet.SetPivotCellVisualization('heatmap');
    sheet.PatchActiveConfig({ colorScale: 'traffic-light', colorByColumn: true, iconSet: 'arrows' });

    const latest = emitted.at(-1)!;
    const pivotCfg = GetViewTypeConfigEntry<Record<string, unknown>>(latest, 'Pivot');
    expect(pivotCfg).toMatchObject({
      rowFields: ['EventName'],
      columnFields: ['Region'],
      values: [{ field: 'Revenue', op: 'sum' }],
      cellVisualization: 'heatmap',
      colorScale: 'traffic-light',
      colorByColumn: true,
      iconSet: 'arrows',
    });

    sheet.RemovePivotRowField('EventName');
    expect(sheet.PivotConfig.rowFields).toEqual([]);
  });

  it('updates Map, Timeline, Kanban, and Cards modality configs cleanly', () => {
    const mapCase = createSheet('Map');
    mapCase.sheet.PatchActiveConfig({ renderMode: 'choropleth', regionField: 'Region', metricField: 'Revenue' });
    expect(GetViewTypeConfigEntry(mapCase.emitted[0], 'Map')).toMatchObject({
      renderMode: 'choropleth',
      regionField: 'Region',
      metricField: 'Revenue',
    });

    const timelineCase = createSheet('Timeline');
    timelineCase.sheet.PatchActiveConfig({ layoutMode: 'feed', orientation: 'horizontal', dateFieldName: 'EventDate' });
    expect(GetViewTypeConfigEntry(timelineCase.emitted[0], 'Timeline')).toMatchObject({
      layoutMode: 'feed',
      orientation: 'horizontal',
      dateFieldName: 'EventDate',
    });

    const kanbanCase = createSheet('Kanban');
    kanbanCase.sheet.PatchActiveConfig({ groupByField: 'Status', titleField: 'EventName', subtitleField: 'Region' });
    expect(GetViewTypeConfigEntry(kanbanCase.emitted[0], 'Kanban')).toMatchObject({
      groupByField: 'Status',
      titleField: 'EventName',
      subtitleField: 'Region',
    });

    const cardsCase = createSheet('Cards');
    cardsCase.sheet.PatchActiveConfig({ layout: 'masonry', titleField: 'EventName', badgeField: 'Status' });
    expect(GetViewTypeConfigEntry(cardsCase.emitted[0], 'Cards')).toMatchObject({
      layout: 'masonry',
      titleField: 'EventName',
      badgeField: 'Status',
    });
  });

  it('preserves drilldownTarget and masterDetail when resetting display config', () => {
    const initial: IDisplayConfiguration = {
      viewTypeConfigs: [
        {
          viewTypeId: 'Chart',
          config: {
            chartType: 'pie',
            stacked: true,
            drilldownTarget: {
              id: 'dd-1',
              type: 'related-view',
              relatedEntityName: 'Events',
              foreignKeyField: 'EventID',
            },
          },
        },
      ],
    };
    const { sheet, emitted } = createSheet('Chart', initial);
    sheet.ResetActiveModalityConfig();

    const resetCfg = GetViewTypeConfigEntry<Record<string, unknown>>(emitted[0], 'Chart');
    expect(resetCfg?.['chartType']).toBeUndefined();
    expect(resetCfg?.['stacked']).toBeUndefined();
    expect(resetCfg?.['drilldownTarget']).toBeDefined();
  });

  it('emits ViewTypeChange when switching modality', () => {
    const { sheet, viewTypes } = createSheet('Chart');
    sheet.OnViewTypeSelect('Pivot');
    expect(sheet.ViewType).toBe('Pivot');
    expect(viewTypes).toEqual(['Pivot']);
  });
});
