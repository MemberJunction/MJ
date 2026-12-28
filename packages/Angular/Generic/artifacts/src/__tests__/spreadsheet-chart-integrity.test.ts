// @vitest-environment jsdom
import '@angular/compiler';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { SpreadsheetEngine, type SpreadsheetChartSpec } from '@memberjunction/core-entities';
import { SpreadsheetArtifactViewerComponent } from '../lib/components/plugins/spreadsheet-artifact-viewer.component';

describe('Financial chart SVG geometry', () => {
  function fixture(values: Array<number | null>) {
    const engine = SpreadsheetEngine.Instance;
    const wb = engine.CreateEmptyWorkbook('Forecast');
    const sheet = wb.Worksheets[0];
    const chart: SpreadsheetChartSpec = {
      SheetID: sheet.SheetID, ChartID: 'net', ChartType: 'pie', Title: 'Net', PositionCell: 'C2',
      SourceRange: `A1:B${values.length}`, HasHeaderRow: false,
    };
    sheet.Charts.push(chart);
    values.forEach((Value, index) => {
      engine.SetCell(wb, sheet.SheetID, 'A' + (index + 1), { Value: 'Item ' + index }, false);
      engine.SetCell(wb, sheet.SheetID, 'B' + (index + 1), { Value }, false);
    });
    const viewer = Object.create(SpreadsheetArtifactViewerComponent.prototype) as SpreadsheetArtifactViewerComponent;
    Object.assign(viewer, { Workbook: wb, SelectedChartSeriesByChartID: {} });
    const dataset = viewer.GetChartDataset(chart)!;
    return { viewer, chart, dataset, series: viewer.GetActiveChartSeries(chart, dataset) };
  }

  it('refuses a positive-only pie when half the observations are negative', () => {
    const { viewer, chart, dataset, series } = fixture([6, -12, 6, -12]);
    expect(viewer.HasNegativeChartValues(series)).toBe(true);
    expect(viewer.GetChartPieSlices(chart, dataset, series)).toEqual([]);
  });

  it('preserves missing periods in bars and splits line and area geometry on gaps', () => {
    const { viewer, chart, dataset, series } = fixture([6, -12, null, 0, 9]);
    const domain = viewer.GetChartDomain(series);
    const bars = viewer.GetChartBarRects(chart, dataset, series, domain.MaxValue);
    expect(bars.map(bar => bar.Value)).toEqual([6, -12, 0, 9]);
    expect(bars[1].Y).toBe(domain.ZeroY);
    expect(bars[1].Height).toBeGreaterThan(0);
    const segments = viewer.GetChartLineSeries(dataset, series, domain.MaxValue);
    expect(segments.map(segment => segment.Points.map(p => p.Index))).toEqual([[0, 1], [3, 4]]);
    expect(segments.every(segment => segment.AreaPath.endsWith('Z'))).toBe(true);
  });
});

it('reopens native workbook names and formulas in SheetJS without the MJ metadata sheet', () => {
  const engine = SpreadsheetEngine.Instance;
  const workbook = engine.CreateEmptyWorkbook('Forecast', ['Data']);
  const sheet = workbook.Worksheets[0];
  engine.SetCell(workbook, sheet.SheetID, 'A1', { Value: 7 });
  engine.SetCell(workbook, sheet.SheetID, 'A2', { Value: 16 });
  engine.SetNamedRange(workbook, { Name: 'SalesRange', SheetID: sheet.SheetID, Range: 'A1:A2' });
  engine.SetCell(workbook, sheet.SheetID, 'C1', { Formula: '=SUM(SalesRange)' });
  const file = XLSX.read(engine.ExportToXlsxBytes(workbook, false), { type: 'array' });
  expect(file.SheetNames).toEqual(['Data']);
  expect(file.Workbook?.Names).toContainEqual({ Name: 'SalesRange', Ref: "'Data'!$A$1:$A$2" });
  expect(file.Sheets.Data.C1).toMatchObject({ f: 'SUM(SalesRange)', v: 23 });
});
