import { describe, expect, it } from 'vitest';
import { ComputeStatTileProps } from '../core/index.js';

describe('ComputeStatTileProps', () => {
  it('composes Card and Metric by default without optional badge/icon/sparkline', () => {
    const res = ComputeStatTileProps();
    expect(res.SafeSize).toBe('md');
    expect(res.IsCompact).toBe(false);
    expect(res.Badge).toBeNull();
    expect(res.BadgeText).toBeNull();
    expect(res.Icon).toBeNull();
    expect(res.Sparkline.Enabled).toBe(false);
    expect(res.Sparkline.Values).toEqual([]);
    expect(res.Sparkline.SvgPolylinePoints).toBe('');
    expect(res.AriaRole).toBe('region');
    expect(res.Classes).toEqual(['mj-stat-tile', 'mj-stat-tile-md']);
  });

  it('composes Badge, Icon, Sparkline metadata, interactive no-drag, and compact xs desktop-widget mode', () => {
    const compact = ComputeStatTileProps({
      Interactive: true,
      Selected: true,
      Hovered: true,
      Size: 'xs',
      Tone: 'success',
      VisualRole: 'kpi-tile',
      Label: 'Active Sessions',
      Value: 184,
      Unit: 'live',
      FormattedDelta: '+8%',
      Trend: 'up',
      BadgeText: 'Realtime',
      BadgeTone: 'info',
      BadgeVariant: 'solid',
      IconName: 'activity',
      IconTone: 'success',
      SparklineValues: [10, 20, 15, 30],
    });

    expect(compact.IsCompact).toBe(true);
    expect(compact.IsInteractive).toBe(true);
    expect(compact.AppRegion).toBe('no-drag');
    expect(compact.AriaRole).toBe('button');
    expect(compact.IsSelected).toBe(true);
    expect(compact.AriaPressed).toBeNull();
    expect(compact.TabIndex).toBe(0);
    expect(compact.Badge?.SafeSize).toBe('xs');
    expect(compact.Badge?.SafeTone).toBe('info');
    expect(compact.Badge?.SafeVariant).toBe('solid');
    expect(compact.Icon?.SafeName).toBe('activity');
    expect(compact.Icon?.SafeSize).toBe('sm');
    expect(compact.Icon?.IsDecorative).toBe(true);
    expect(compact.Sparkline.Enabled).toBe(true);
    expect(compact.Sparkline.Values).toEqual([10, 20, 15, 30]);
    expect(compact.Sparkline.NormalizedPoints).toHaveLength(4);
    expect(compact.Sparkline.SvgPolylinePoints).toContain('0,22');
    expect(compact.Sparkline.SvgPolylinePoints).toContain('100,2');
    expect(compact.CssVars['--_mj-stat-tile-padding']).toBe('var(--mj-stat-tile-xs-padding, var(--mj-space-2))');
    expect(compact.CssVars['--_mj-stat-tile-gap']).toBe('var(--mj-stat-tile-xs-gap, var(--mj-space-2))');
    expect(compact.CssVars['--_mj-stat-tile-min-height']).toBe(
      'var(--mj-stat-tile-xs-min-height, var(--mj-control-height-xs))',
    );
    expect(compact.CssVars['--_mj-card-explicit-padding']).toBeUndefined();
    expect(compact.CssVars['--_mj-card-explicit-gap']).toBeUndefined();
    expect(compact.CssVars['--_mj-metric-min-height']).toBeUndefined();
    expect(compact.CssVars['--_mj-metric-gap']).toBeUndefined();
    expect(compact.CssVars['--_mj-tone-bg']).toContain('--mj-card-bg');
    expect(compact.Classes).toEqual([
      'mj-stat-tile',
      'mj-stat-tile-xs',
      'mj-stat-tile-compact',
      'mj-stat-tile-interactive',
      'mj-stat-tile-has-sparkline',
      'is-selected',
      'is-hover',
    ]);
  });

  it('handles single-point/flat sparkline values, HasSparkline without values, sm/custom sizes, and disabled state', () => {
    const flatSpark = ComputeStatTileProps({
      Size: 'sm',
      SparklineValues: [5, 5],
      BadgeText: 'Flat',
      IconName: 'minus',
    });
    expect(flatSpark.Metric.SafeDensity).toBe('sm');
    expect(flatSpark.Badge?.SafeSize).toBe('sm');
    expect(flatSpark.Icon?.SafeSize).toBe('md');
    expect(flatSpark.Sparkline.NormalizedPoints).toEqual([
      { X: 0, Y: 12 },
      { X: 100, Y: 12 },
    ]);

    const singleSpark = ComputeStatTileProps({
      Size: 'custom-tile',
      SparklineValues: [42, Number.NaN],
      Interactive: true,
      Disabled: true,
      AriaLabel: 'Custom Tile',
    });
    expect(singleSpark.Classes).toContain('mj-stat-tile-md');
    expect(singleSpark.Classes).toContain('mj-stat-tile-disabled');
    expect(singleSpark.AriaDisabled).toBe('true');
    expect(singleSpark.AriaLabel).toBe('Custom Tile');
    expect(singleSpark.Sparkline.Values).toEqual([42]);
    expect(singleSpark.Sparkline.NormalizedPoints).toEqual([{ X: 0, Y: 12 }]);

    const slotOnlySpark = ComputeStatTileProps({ HasSparkline: true });
    expect(slotOnlySpark.Sparkline.Enabled).toBe(true);
    expect(slotOnlySpark.Sparkline.SvgPolylinePoints).toBe('');
  });

  it('routes padding, gap, and min-height through sized public tokens on non-default sizes and leaves md unset for base tokens', () => {
    const md = ComputeStatTileProps({ Size: 'md' });
    expect(md.CssVars['--_mj-stat-tile-padding']).toBeUndefined();
    expect(md.CssVars['--_mj-stat-tile-gap']).toBeUndefined();
    expect(md.CssVars['--_mj-stat-tile-min-height']).toBeUndefined();
    expect(md.CssVars['--_mj-card-explicit-padding']).toBeUndefined();
    expect(md.CssVars['--_mj-card-explicit-gap']).toBeUndefined();

    const sm = ComputeStatTileProps({ Size: 'sm' });
    expect(sm.CssVars['--_mj-stat-tile-padding']).toBe('var(--mj-stat-tile-sm-padding, var(--mj-space-3))');
    expect(sm.CssVars['--_mj-stat-tile-gap']).toBe('var(--mj-stat-tile-sm-gap, var(--mj-space-3))');
    expect(sm.CssVars['--_mj-stat-tile-min-height']).toBe(
      'var(--mj-stat-tile-sm-min-height, var(--mj-control-height-sm))',
    );

    const lg = ComputeStatTileProps({ Size: 'lg' });
    expect(lg.CssVars['--_mj-stat-tile-padding']).toBe('var(--mj-stat-tile-lg-padding, var(--mj-space-6))');
    expect(lg.CssVars['--_mj-stat-tile-gap']).toBe('var(--mj-stat-tile-lg-gap, var(--mj-space-4))');
    expect(lg.CssVars['--_mj-stat-tile-min-height']).toBe(
      'var(--mj-stat-tile-lg-min-height, var(--mj-control-height-lg))',
    );

    const custom = ComputeStatTileProps({ Size: 'xxl' });
    expect(custom.CssVars['--_mj-stat-tile-padding']).toBe('var(--mj-stat-tile-xxl-padding, var(--mj-space-4))');
    expect(custom.CssVars['--_mj-stat-tile-gap']).toBe('var(--mj-stat-tile-xxl-gap, var(--mj-space-3))');
    expect(custom.CssVars['--_mj-stat-tile-min-height']).toBe(
      'var(--mj-stat-tile-xxl-min-height, var(--mj-control-height-md))',
    );
  });
});
