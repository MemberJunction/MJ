import { describe, expect, it } from 'vitest';
import { ComputeBadgeProps } from '../core/index.js';

describe('ComputeBadgeProps', () => {
  it('computes default subtle sm neutral non-interactive badge props', () => {
    const res = ComputeBadgeProps();
    expect(res.SafeTone).toBe('neutral');
    expect(res.SafeVariant).toBe('subtle');
    expect(res.SafeSize).toBe('sm');
    expect(res.SafeIcon).toBeNull();
    expect(res.HasDot).toBe(false);
    expect(res.HasIcon).toBe(false);
    expect(res.IsPill).toBe(false);
    expect(res.IsInteractive).toBe(false);
    expect(res.AppRegion).toBeNull();
    expect(res.AriaRole).toBeNull();
    expect(res.TabIndex).toBeNull();
    expect(res.AriaLabel).toBeNull();
    expect(res.Classes).toEqual(['mj-badge', 'mj-badge-subtle', 'mj-badge-sm']);
    expect(res.CssVars).toEqual({});
  });

  it('supports solid/outline variants, sizes xs/md/custom, dot, icon, pill, and visual role', () => {
    const solid = ComputeBadgeProps({
      Tone: 'success',
      Variant: 'solid',
      Size: 'md',
      Dot: true,
      Icon: 'check',
      Pill: true,
      VisualRole: 'status-pill',
      AriaLabel: '  Active Status  ',
    });

    expect(solid.Classes).toEqual([
      'mj-badge',
      'mj-badge-solid',
      'mj-badge-md',
      'mj-badge-pill',
      'mj-badge-dot',
      'mj-badge-has-icon',
    ]);
    expect(solid.SafeIcon).toBe('check');
    expect(solid.HasDot).toBe(true);
    expect(solid.HasIcon).toBe(true);
    expect(solid.IsPill).toBe(true);
    expect(solid.AriaLabel).toBe('Active Status');
    expect(solid.CssVars['--_mj-badge-min-height']).toBe('var(--mj-badge-md-min-height, var(--mj-control-height-xs))');
    expect(solid.CssVars['--_mj-tone-bg']).toContain('--mj-tone-success-bg');
    expect(solid.CssVars['--_mj-visual-role-radius']).toContain('--mj-visual-role-status-pill-radius');

    const xs = ComputeBadgeProps({ Variant: 'outline', Size: 'xs' });
    expect(xs.Classes).toEqual(['mj-badge', 'mj-badge-outline', 'mj-badge-xs']);
    expect(xs.CssVars['--_mj-badge-min-height']).toBe('var(--mj-badge-xs-min-height, 18px)');

    const custom = ComputeBadgeProps({ Variant: 'custom-chip', Size: 'xl', Icon: 'INVALID ICON!' });
    expect(custom.SafeVariant).toBe('custom-chip');
    expect(custom.Classes).toContain('mj-badge-subtle');
    expect(custom.Classes).toContain('mj-badge-sm');
    expect(custom.SafeIcon).toBeNull();
    expect(custom.CssVars['--_mj-badge-min-height']).toBe('var(--mj-badge-xl-min-height, var(--mj-control-height-xs))');
    expect(custom.CssVars['--_mj-badge-font-size']).toBe('var(--mj-badge-xl-font-size, var(--mj-text-xs))');
    expect(custom.CssVars['--_mj-badge-padding-inline']).toBe('var(--mj-space-xl, var(--mj-space-2))');
  });

  it('enables button role, tabIndex=0, and no-drag metadata when interactive and sanitizes blank strings', () => {
    const interactive = ComputeBadgeProps({ Interactive: true, AriaLabel: '   ', Icon: '   ' });
    expect(interactive.IsInteractive).toBe(true);
    expect(interactive.AppRegion).toBe('no-drag');
    expect(interactive.AriaRole).toBe('button');
    expect(interactive.TabIndex).toBe(0);
    expect(interactive.AriaLabel).toBeNull();
    expect(interactive.SafeIcon).toBeNull();
    expect(interactive.Classes).toContain('mj-badge-interactive');
  });
});
