import { describe, expect, it } from 'vitest';
import { ComputeCardProps, ComputeStatTileProps } from '../core/index.js';

describe('ComputeCardProps', () => {
  it('computes default elevated sm passive card props', () => {
    const res = ComputeCardProps();
    expect(res.SafeLevel).toBe('elevated');
    expect(res.SafeElevation).toBe('sm');
    expect(res.SafePadding).toBe('md');
    expect(res.SafeGap).toBe('md');
    expect(res.SafeRadius).toBe('surface');
    expect(res.IsSunken).toBe(false);
    expect(res.IsInteractive).toBe(false);
    expect(res.AppRegion).toBeNull();
    expect(res.AriaRole).toBeNull();
    expect(res.TabIndex).toBeNull();
    expect(res.AriaPressed).toBeNull();
    expect(res.AriaDisabled).toBeNull();
    expect(res.Classes).toEqual(['mj-card', 'mj-card-elevated']);
    expect(res.CssVars).toEqual({});
  });

  it('enforces sunken passive invariants and disabled interactive semantics', () => {
    const sunken = ComputeCardProps({
      Level: 'sunken',
      Interactive: true,
      Selected: true,
      Hovered: true,
      AriaLabel: 'Sunken summary',
    });
    expect(sunken.IsSunken).toBe(true);
    expect(sunken.IsInteractive).toBe(false);
    expect(sunken.IsSelected).toBe(false);
    expect(sunken.IsHovered).toBe(false);
    expect(sunken.AppRegion).toBeNull();
    expect(sunken.AriaRole).toBe('region');
    expect(sunken.AriaLabel).toBe('Sunken summary');
    expect(sunken.Classes).toEqual(['mj-card', 'mj-card-sunken']);

    const interactive = ComputeCardProps({
      Interactive: true,
      Selected: true,
      Hovered: true,
      Padding: 'lg',
      Gap: 'xs',
      Radius: 'none',
      Elevation: 'lg',
      Tone: 'success',
      VisualRole: 'summary-card',
      AriaLabel: 'Revenue card',
    });
    expect(interactive.IsInteractive).toBe(true);
    expect(interactive.AppRegion).toBe('no-drag');
    expect(interactive.AriaRole).toBe('button');
    expect(interactive.TabIndex).toBe(0);
    expect(interactive.IsSelected).toBe(true);
    expect(interactive.AriaPressed).toBeNull();
    expect(interactive.AriaDisabled).toBeNull();
    expect(interactive.CssVars['--_mj-card-explicit-radius']).toBe('0px');
    expect(interactive.CssVars['--_mj-card-explicit-gap']).toBe('var(--mj-space-2)');
    expect(interactive.CssVars['--_mj-card-elevation-shadow']).toBe('var(--mj-shadow-lg)');
    expect(interactive.CssVars['--_mj-visual-role-padding']).toContain('--mj-visual-role-summary-card-padding');

    const disabledInteractive = ComputeCardProps({ Interactive: true, Disabled: true });
    expect(disabledInteractive.IsDisabled).toBe(true);
    expect(disabledInteractive.TabIndex).toBeNull();
    expect(disabledInteractive.AriaPressed).toBeNull();
    expect(disabledInteractive.AriaDisabled).toBe('true');
    expect(disabledInteractive.Classes).toContain('mj-card-disabled');
  });

  it.each([
    { Pressed: undefined, Selected: undefined, ariaPressed: null, isSelected: false },
    { Pressed: null, Selected: false, ariaPressed: null, isSelected: false },
    { Pressed: false, Selected: false, ariaPressed: 'false', isSelected: false },
    { Pressed: true, Selected: false, ariaPressed: 'true', isSelected: true },
    { Pressed: null, Selected: true, ariaPressed: null, isSelected: true },
    { Pressed: true, Selected: true, ariaPressed: 'true', isSelected: true },
    { Pressed: false, Selected: true, ariaPressed: 'false', isSelected: true },
  ])('maps Pressed=$Pressed and Selected=$Selected to aria-pressed=$ariaPressed', (row) => {
    const { Pressed, Selected, ariaPressed, isSelected } = row;
    const interactive = ComputeCardProps({ Interactive: true, Pressed, Selected });
    expect(interactive.AriaPressed).toBe(ariaPressed);
    expect(interactive.IsSelected).toBe(isSelected);
    expect(ComputeStatTileProps({ Interactive: true, Pressed, Selected }).AriaPressed).toBe(ariaPressed);
    expect(ComputeCardProps({ Interactive: false, Pressed, Selected }).AriaPressed).toBeNull();
  });

  it('handles custom level/padding/gap/radius slugs cleanly', () => {
    const custom = ComputeCardProps({
      Level: 'floating-panel',
      Padding: '7',
      Gap: '3',
      Radius: 'pill',
      AriaLabel: '   ',
    });
    expect(custom.Classes).toContain('mj-card-base');
    expect(custom.AriaLabel).toBeNull();
    expect(custom.AriaRole).toBeNull();
    expect(custom.CssVars['--_mj-card-level-bg']).toBe('var(--mj-surface-floating-panel-bg, var(--mj-bg-surface))');
    expect(custom.CssVars['--_mj-card-explicit-padding']).toBe('var(--mj-space-7)');
    expect(custom.CssVars['--_mj-card-explicit-gap']).toBe('var(--mj-space-3)');
    expect(custom.CssVars['--_mj-card-explicit-radius']).toBe('var(--mj-radius-pill)');
  });

  it('supports bare level and Frameless mode', () => {
    const bare = ComputeCardProps({ Level: 'bare', Frameless: true });
    expect(bare.SafeLevel).toBe('bare');
    expect(bare.Classes).toContain('mj-card-bare');
    expect(bare.Classes).toContain('mj-card-frameless');
  });
});
