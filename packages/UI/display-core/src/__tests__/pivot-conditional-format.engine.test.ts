import { describe, expect, it } from 'vitest';
import {
  CreateDefaultPivotValueRangeRule,
  IsPivotColorScalePreset,
  IsPivotSemanticTone,
  PIVOT_COLOR_SCALE_OPTIONS,
  ResolveEffectivePivotColorScale,
  PIVOT_ICON_SET_OPTIONS,
  PIVOT_PRESET_ICONS,
  PIVOT_SEMANTIC_TONE_OPTIONS,
  ResolvePivotCellFormat,
  ResolvePivotColumnTone,
  ResolveSemanticColumnTone,
  SanitizePivotIconClass,
  ValidateTypedDisplayConfig,
  type PivotViewConfigSpec,
} from '../index.js';

describe('Pivot Conditional Formatting Engine (Pure L0)', () => {
  const bounds = { Min: 0, Max: 100 };

  it('exposes complete canonical option catalogs for Angular and React property sheets', () => {
    expect(PIVOT_COLOR_SCALE_OPTIONS.map((o) => o.Value)).toEqual([
      'brand',
      'traffic-light',
      'traffic-light-reverse',
      'warm-heat',
      'cool-blue',
      'diverging',
      'distinct-columns',
    ]);
    expect(PIVOT_ICON_SET_OPTIONS.map((o) => o.Value)).toEqual([
      'none',
      'arrows',
      'dots',
      'stars',
      'medals',
      'check-warn-x',
    ]);
    expect(PIVOT_SEMANTIC_TONE_OPTIONS).toHaveLength(11);
    expect(PIVOT_PRESET_ICONS.length).toBeGreaterThanOrEqual(10);
  });

  it('resolves every built-in colorScale preset deterministically', () => {
    const lowBrand = ResolvePivotCellFormat({ Value: 10, Bounds: bounds, Config: { colorScale: 'brand' } });
    expect(lowBrand.Tone).toBe('brand');
    expect(lowBrand.IntensityPct).toBe(10);

    const tlLow = ResolvePivotCellFormat({ Value: 10, Bounds: bounds, Config: { colorScale: 'traffic-light' } });
    const tlMid = ResolvePivotCellFormat({ Value: 50, Bounds: bounds, Config: { colorScale: 'traffic-light' } });
    const tlHigh = ResolvePivotCellFormat({ Value: 95, Bounds: bounds, Config: { colorScale: 'traffic-light' } });
    expect(tlLow.Tone).toBe('danger');
    expect(tlMid.Tone).toBe('warning');
    expect(tlHigh.Tone).toBe('success');

    const revLow = ResolvePivotCellFormat({ Value: 10, Bounds: bounds, Config: { colorScale: 'traffic-light-reverse' } });
    const revHigh = ResolvePivotCellFormat({ Value: 95, Bounds: bounds, Config: { colorScale: 'traffic-light-reverse' } });
    expect(revLow.Tone).toBe('success');
    expect(revHigh.Tone).toBe('danger');

    const warmLow = ResolvePivotCellFormat({ Value: 15, Bounds: bounds, Config: { colorScale: 'warm-heat' } });
    const warmMid = ResolvePivotCellFormat({ Value: 50, Bounds: bounds, Config: { colorScale: 'warm-heat' } });
    const warmHigh = ResolvePivotCellFormat({ Value: 90, Bounds: bounds, Config: { colorScale: 'warm-heat' } });
    expect([warmLow.Tone, warmMid.Tone, warmHigh.Tone]).toEqual(['info', 'warning', 'danger']);

    const coolLow = ResolvePivotCellFormat({ Value: 20, Bounds: bounds, Config: { colorScale: 'cool-blue' } });
    const coolHigh = ResolvePivotCellFormat({ Value: 80, Bounds: bounds, Config: { colorScale: 'cool-blue' } });
    expect(coolLow.Tone).toBe('accent-2');
    expect(coolHigh.Tone).toBe('info');

    const divLow = ResolvePivotCellFormat({ Value: 10, Bounds: bounds, Config: { colorScale: 'diverging' } });
    const divMid = ResolvePivotCellFormat({ Value: 50, Bounds: bounds, Config: { colorScale: 'diverging' } });
    const divHigh = ResolvePivotCellFormat({ Value: 90, Bounds: bounds, Config: { colorScale: 'diverging' } });
    expect([divLow.Tone, divMid.Tone, divHigh.Tone]).toEqual(['info', 'neutral', 'success']);
  });

  it('smart-recognizes Gold/Silver/Bronze/None and status names for colorByColumn and distinct-columns', () => {
    expect(ResolveSemanticColumnTone('Gold', 0)).toBe('warning');
    expect(ResolveSemanticColumnTone('Silver', 1)).toBe('info');
    expect(ResolveSemanticColumnTone('Bronze', 2)).toBe('accent-3');
    expect(ResolveSemanticColumnTone('None', 3)).toBe('neutral');
    expect(ResolveSemanticColumnTone('Closed Won', 4)).toBe('success');
    expect(ResolveSemanticColumnTone('Failed', 5)).toBe('danger');
    expect(ResolveSemanticColumnTone('North America', 0)).toBe('brand');
    expect(ResolveSemanticColumnTone('EMEA', 1)).toBe('accent-2');

    const cfg: PivotViewConfigSpec = { colorByColumn: true };
    const goldCell = ResolvePivotCellFormat({ Value: 40, Bounds: bounds, ColumnLabel: 'Gold', ColumnIndex: 0, Config: cfg });
    const silverCell = ResolvePivotCellFormat({ Value: 40, Bounds: bounds, ColumnLabel: 'Silver', ColumnIndex: 1, Config: cfg });
    const bronzeCell = ResolvePivotCellFormat({ Value: 40, Bounds: bounds, ColumnLabel: 'Bronze', ColumnIndex: 2, Config: cfg });
    const noneCell = ResolvePivotCellFormat({ Value: 40, Bounds: bounds, ColumnLabel: 'None', ColumnIndex: 3, Config: cfg });
    expect([goldCell.Tone, silverCell.Tone, bronzeCell.Tone, noneCell.Tone]).toEqual([
      'warning',
      'info',
      'accent-3',
      'neutral',
    ]);
    expect(ResolvePivotColumnTone({ ColumnLabel: 'Bronze', ColumnIndex: 2, Config: cfg })).toBe('accent-3');
  });

  it('evaluates custom valueRanges in both value and percent bases and honors applyTo', () => {
    const cfg: PivotViewConfigSpec = {
      colorScale: 'brand',
      valueRanges: [
        { min: 80, basis: 'percent', tone: 'success', icon: 'fa-solid fa-trophy', label: 'Top 20%', applyTo: 'both' },
        { min: 20, max: 50, basis: 'value', tone: 'warning', icon: 'fa-solid fa-star', label: 'Mid Tier', applyTo: 'cell' },
        { max: 10, basis: 'value', tone: 'danger', applyTo: 'bar' },
      ],
    };

    const top = ResolvePivotCellFormat({ Value: 90, Bounds: { Min: 0, Max: 100 }, Config: cfg });
    expect(top.CellTone).toBe('success');
    expect(top.BarTone).toBe('success');
    expect(top.IconClass).toBe('fa-solid fa-trophy');
    expect(top.AriaLabel).toBe('Top 20%');

    const mid = ResolvePivotCellFormat({ Value: 35, Bounds: { Min: 0, Max: 100 }, Config: cfg });
    expect(mid.CellTone).toBe('warning');
    expect(mid.BarTone).toBe('brand');
    expect(mid.IconClass).toBe('fa-solid fa-star');

    const low = ResolvePivotCellFormat({ Value: 5, Bounds: { Min: 0, Max: 100 }, Config: cfg });
    expect(low.CellTone).toBe('brand');
    expect(low.BarTone).toBe('danger');
  });

  it('enforces columnRules precedence: columnKey+metricField > columnKey > metricField > top-level', () => {
    const cfg: PivotViewConfigSpec = {
      colorScale: 'brand',
      iconSet: 'dots',
      valueRanges: [{ min: 0, max: 100, tone: 'neutral', label: 'Global' }],
      columnRules: [
        { metricField: 'Entries', tone: 'accent-1', iconSet: 'stars' },
        { columnKey: 'Gold', tone: 'warning', iconSet: 'medals' },
        {
          columnKey: 'Gold',
          metricField: 'Entries',
          tone: 'success',
          valueRanges: [{ min: 5, tone: 'warning', icon: 'fa-solid fa-trophy', label: 'Gold Champion' }],
        },
      ],
    };

    const exact = ResolvePivotCellFormat({
      Value: 12,
      Bounds: bounds,
      ColumnKey: 'Gold',
      ColumnLabel: 'Gold',
      MetricField: 'Entries',
      MetricLabel: 'Entries',
      Config: cfg,
    });
    expect(exact.Tone).toBe('warning');
    expect(exact.IconClass).toBe('fa-solid fa-trophy');
    expect(exact.MatchedRuleLabel).toBe('Gold Champion');

    const colOnly = ResolvePivotCellFormat({
      Value: 12,
      Bounds: bounds,
      ColumnKey: 'Gold',
      ColumnLabel: 'Gold',
      MetricField: 'Share',
      MetricLabel: 'Share',
      Config: cfg,
    });
    expect(colOnly.Tone).toBe('warning');
    expect(colOnly.IconClass).toBe('fa-solid fa-trophy');

    const metricOnly = ResolvePivotCellFormat({
      Value: 90,
      Bounds: bounds,
      ColumnKey: 'Other',
      ColumnLabel: 'Other',
      MetricField: 'Entries',
      MetricLabel: 'Entries',
      Config: cfg,
    });
    expect(metricOnly.Tone).toBe('accent-1');
    expect(metricOnly.IconClass).toBe('fa-solid fa-star');
  });

  it('resolves all built-in icon sets and sanitizes unsafe icon class names', () => {
    expect(SanitizePivotIconClass('fa-solid fa-trophy')).toBe('fa-solid fa-trophy');
    expect(SanitizePivotIconClass('fa-solid fa-trophy" onclick="alert(1)')).toBeNull();
    expect(SanitizePivotIconClass('evil-class')).toBeNull();

    const arrowHigh = ResolvePivotCellFormat({ Value: 90, Bounds: bounds, Config: { iconSet: 'arrows', iconPosition: 'end' } });
    expect(arrowHigh.IconClass).toBe('fa-solid fa-arrow-trend-up');
    expect(arrowHigh.IconTone).toBe('success');
    expect(arrowHigh.IconPosition).toBe('end');

    const checkLow = ResolvePivotCellFormat({ Value: 5, Bounds: bounds, Config: { iconSet: 'check-warn-x' } });
    expect(checkLow.IconClass).toBe('fa-solid fa-circle-xmark');
    expect(checkLow.IconTone).toBe('danger');

    // Medals omit icons on zero values and 'None' columns
    const goldZero = ResolvePivotCellFormat({ Value: 0, Bounds: bounds, ColumnLabel: 'Gold', Config: { iconSet: 'medals' } });
    const nonePositive = ResolvePivotCellFormat({ Value: 25, Bounds: bounds, ColumnLabel: 'None', Config: { iconSet: 'medals' } });
    const bronzePositive = ResolvePivotCellFormat({ Value: 15, Bounds: bounds, ColumnLabel: 'Bronze', Config: { iconSet: 'medals' } });
    expect(goldZero.IconClass).toBeNull();
    expect(nonePositive.IconClass).toBeNull();
    expect(bronzePositive.IconClass).toBe('fa-solid fa-award');
    expect(bronzePositive.IconTone).toBe('accent-3');
  });

  it('validates new Pivot conditional formatting fields cleanly in ValidateTypedDisplayConfig', () => {
    const valid = ValidateTypedDisplayConfig('Pivot', {
      cellVisualization: 'heatmap',
      colorScale: 'traffic-light',
      colorByColumn: true,
      iconSet: 'medals',
      iconPosition: 'start',
      valueRanges: [{ min: 10, max: 50, basis: 'value', tone: 'warning', icon: 'fa-solid fa-star', applyTo: 'both' }],
      columnRules: [{ columnKey: 'Gold', tone: 'warning', iconSet: 'medals' }],
    });
    expect(valid.Valid).toBe(true);
    expect(valid.Errors).toEqual([]);

    const invalid = ValidateTypedDisplayConfig('Pivot', {
      colorScale: 'neon-rainbow',
      valueRanges: [{ min: 50, max: 10, tone: 'warning' }],
      columnRules: [{ columnKey: 'Gold', tone: 'not-a-tone' }],
    });
    expect(invalid.Valid).toBe(false);
    expect(invalid.Errors.length).toBeGreaterThanOrEqual(3);
  });

  it('handles signed diverging bounds centered on 0, bar-only applyTo isolation, non-overlapping defaults, and WCAG default arrows', () => {
    // Signed diverging bounds center on 0
    const signedBounds = { Min: -10, Max: 1000 };
    const negLoss = ResolvePivotCellFormat({ Value: -5, Bounds: signedBounds, Config: { colorScale: 'diverging' } });
    const zeroVal = ResolvePivotCellFormat({ Value: 0, Bounds: signedBounds, Config: { colorScale: 'diverging' } });
    const posGain = ResolvePivotCellFormat({ Value: 400, Bounds: signedBounds, Config: { colorScale: 'diverging' } });
    expect(negLoss.Tone).toBe('info');
    expect(negLoss.AriaLabel).toBe('Below zero');
    expect(zeroVal.Tone).toBe('neutral');
    expect(posGain.Tone).toBe('success');
    expect(posGain.AriaLabel).toBe('Above zero');

    // applyTo: bar must NOT boost cell heatmap intensity or overwrite cellTone
    const barOnly = ResolvePivotCellFormat({
      Value: 5,
      Bounds: { Min: 0, Max: 100 },
      Config: {
        colorScale: 'brand',
        valueRanges: [{ max: 10, tone: 'danger', applyTo: 'bar' }],
      },
    });
    expect(barOnly.BarTone).toBe('danger');
    expect(barOnly.CellTone).toBe('brand');
    expect(barOnly.IntensityPct).toBe(5);

    // Non-overlapping default range rules partition tertiles
    const r0 = CreateDefaultPivotValueRangeRule(0);
    const r1 = CreateDefaultPivotValueRangeRule(1);
    const r2 = CreateDefaultPivotValueRangeRule(2);
    expect([r0.min, r0.max]).toEqual([67, 100]);
    expect([r1.min, r1.max]).toEqual([33, 66]);
    expect([r2.min, r2.max]).toEqual([0, 32]);

    // WCAG 1.4.1: traffic-light defaults to arrows when iconSet is omitted, honors explicit none
    const tlAuto = ResolvePivotCellFormat({ Value: 90, Bounds: bounds, Config: { colorScale: 'traffic-light' } });
    const tlNone = ResolvePivotCellFormat({ Value: 90, Bounds: bounds, Config: { colorScale: 'traffic-light', iconSet: 'none' } });
    expect(tlAuto.IconClass).toBe('fa-solid fa-arrow-trend-up');
    expect(tlNone.IconClass).toBeNull();

    // Effective color scale precedence and type guards
    expect(ResolveEffectivePivotColorScale({ colorByColumn: true, colorScale: 'traffic-light' })).toBe('traffic-light');
    expect(ResolveEffectivePivotColorScale({ colorByColumn: true })).toBe('distinct-columns');
    expect(IsPivotSemanticTone('accent-3')).toBe(true);
    expect(IsPivotSemanticTone('bogus')).toBe(false);
    expect(IsPivotColorScalePreset('diverging')).toBe(true);
  });
});
