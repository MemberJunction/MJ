import { describe, expect, it } from 'vitest';
import { ComputeMetricProps } from '../core/index.js';

describe('ComputeMetricProps', () => {
  it('computes default md flat metric props cleanly', () => {
    const res = ComputeMetricProps();
    expect(res.SafeLabel).toBe('');
    expect(res.FormattedValue).toBe('—');
    expect(res.FormattedDelta).toBeNull();
    expect(res.HasDelta).toBe(false);
    expect(res.SafeTrend).toBe('flat');
    expect(res.TrendIconName).toBe('minus');
    expect(res.TrendTone).toBe('neutral');
    expect(res.SafeUnit).toBeNull();
    expect(res.HasUnit).toBe(false);
    expect(res.SafeSize).toBe('md');
    expect(res.SafeDensity).toBe('md');
    expect(res.IsCompact).toBe(false);
    expect(res.AriaLabel).toBe('—');
    expect(res.Classes).toEqual(['mj-metric', 'mj-metric-md', 'mj-metric-trend-flat']);
    expect(res.CssVars).toEqual({});
  });

  it('formats numeric and string values, units, deltas, trend tones, and compact xs density', () => {
    const up = ComputeMetricProps({
      Label: 'Monthly Revenue',
      Value: 128400,
      Unit: 'USD',
      FormattedDelta: '+14.2%',
      Trend: 'up',
      Size: 'lg',
      Density: 'xs',
      Tone: 'info',
      VisualRole: 'kpi-highlight',
    });

    expect(up.FormattedValue).toBe('128400');
    expect(up.SafeUnit).toBe('USD');
    expect(up.HasUnit).toBe(true);
    expect(up.FormattedDelta).toBe('+14.2%');
    expect(up.HasDelta).toBe(true);
    expect(up.SafeTrend).toBe('up');
    expect(up.TrendIconName).toBe('arrow-up');
    expect(up.TrendTone).toBe('success');
    expect(up.IsCompact).toBe(true);
    expect(up.Classes).toEqual(['mj-metric', 'mj-metric-lg', 'mj-metric-trend-up', 'mj-metric-compact']);
    expect(up.CssVars['--_mj-metric-min-height']).toBe('var(--mj-metric-xs-min-height, var(--mj-control-height-xs))');
    expect(up.CssVars['--_mj-metric-gap']).toBe('var(--mj-metric-xs-gap, var(--mj-space-0-5))');
    expect(up.CssVars['--_mj-metric-delta-color']).toBe('var(--mj-tone-success-text)');
    expect(up.CssVars['--_mj-visual-role-text']).toContain('--mj-visual-role-kpi-highlight-text');
    expect(up.AriaLabel).toBe('Monthly Revenue: 128400 USD, +14.2%');

    const downXs = ComputeMetricProps({
      Value: '  42.5  ',
      Trend: 'DOWN',
      Size: 'xs',
      AriaLabel: '  Custom Error Rate  ',
    });
    expect(downXs.FormattedValue).toBe('42.5');
    expect(downXs.SafeTrend).toBe('down');
    expect(downXs.TrendIconName).toBe('arrow-down');
    expect(downXs.TrendTone).toBe('error');
    expect(downXs.IsCompact).toBe(true);
    expect(downXs.AriaLabel).toBe('Custom Error Rate');
    expect(downXs.CssVars['--_mj-metric-value-size']).toBe('var(--mj-metric-xs-font-size, var(--mj-text-base))');
    expect(downXs.CssVars['--_mj-metric-min-height']).toBe(
      'var(--mj-metric-xs-min-height, var(--mj-control-height-xs))',
    );
    expect(downXs.CssVars['--_mj-metric-gap']).toBe('var(--mj-metric-xs-gap, var(--mj-space-0-5))');
  });

  it('handles non-finite numbers, blank strings, invalid trends, and custom size slugs safely', () => {
    const fallback = ComputeMetricProps({
      Label: '   ',
      Value: Number.NaN,
      FormattedDelta: '  ',
      Trend: 'sideways',
      Size: 'xxl',
      Density: 'sm',
    });
    expect(fallback.FormattedValue).toBe('—');
    expect(fallback.FormattedDelta).toBeNull();
    expect(fallback.SafeTrend).toBe('flat');
    expect(fallback.Classes).toContain('mj-metric-md');
    expect(fallback.CssVars['--_mj-metric-value-size']).toBe('var(--mj-metric-xxl-font-size, var(--mj-text-2xl))');
    expect(fallback.CssVars['--_mj-metric-min-height']).toBe(
      'var(--mj-metric-sm-min-height, var(--mj-control-height-sm))',
    );

    const lgDensity = ComputeMetricProps({ Density: 'lg' });
    expect(lgDensity.CssVars['--_mj-metric-min-height']).toBe(
      'var(--mj-metric-lg-min-height, var(--mj-control-height-lg))',
    );

    const customDensity = ComputeMetricProps({ Density: 'xl' });
    expect(customDensity.CssVars['--_mj-metric-min-height']).toBe(
      'var(--mj-metric-xl-min-height, var(--mj-control-height-xl))',
    );

    const emptyStringVal = ComputeMetricProps({ Value: '   ', Trend: null });
    expect(emptyStringVal.FormattedValue).toBe('—');
    expect(emptyStringVal.SafeTrend).toBe('flat');
  });
});
