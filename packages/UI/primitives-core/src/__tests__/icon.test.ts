import { describe, expect, it } from 'vitest';
import { ComputeIconProps, ResolveIconSvgPaths } from '../core/index.js';

describe('ComputeIconProps', () => {
  it('defaults to decorative md circle icon with aria-hidden="true"', () => {
    const res = ComputeIconProps();
    expect(res.SafeName).toBe('circle');
    expect(res.SafeSize).toBe('md');
    expect(res.SizePx).toBe(20);
    expect(res.SafeTone).toBe('neutral');
    expect(res.IsDecorative).toBe(true);
    expect(res.AriaHidden).toBe('true');
    expect(res.AriaRole).toBeNull();
    expect(res.AriaLabel).toBeNull();
    expect(res.Classes).toEqual(['mj-icon', 'mj-icon-md', 'mj-icon-decorative']);
    expect(res.CssVars).toEqual({});
  });

  it('switches to role="img" + aria-label when labelled or Decorative=false', () => {
    const labelled = ComputeIconProps({
      Name: 'check',
      Size: 'xl',
      Tone: 'success',
      AriaLabel: '  Verified  ',
      VisualRole: 'status-icon',
    });
    expect(labelled.SizePx).toBe(32);
    expect(labelled.IsDecorative).toBe(false);
    expect(labelled.AriaHidden).toBeNull();
    expect(labelled.AriaRole).toBe('img');
    expect(labelled.AriaLabel).toBe('Verified');
    expect(labelled.Classes).toEqual(['mj-icon', 'mj-icon-xl', 'mj-icon-labelled']);
    expect(labelled.CssVars['--_mj-icon-size']).toBe('var(--mj-icon-size-xl)');
    expect(labelled.CssVars['--_mj-tone-text']).toBe('var(--mj-tone-success-text, var(--mj-icon-color, currentColor))');
    expect(labelled.CssVars['--_mj-visual-role-text']).toContain('--mj-visual-role-status-icon-text');

    const explicitUnlabelled = ComputeIconProps({ Name: 'alert-triangle', Decorative: false, Size: 'xs' });
    expect(explicitUnlabelled.SizePx).toBe(12);
    expect(explicitUnlabelled.IsDecorative).toBe(false);
    expect(explicitUnlabelled.AriaRole).toBe('img');
    expect(explicitUnlabelled.AriaLabel).toBe('alert triangle');

    const forcedDecorative = ComputeIconProps({
      Name: 'info',
      AriaLabel: 'Ignored when decorative',
      Decorative: true,
      Size: 'custom',
    });
    expect(forcedDecorative.IsDecorative).toBe(true);
    expect(forcedDecorative.AriaHidden).toBe('true');
    expect(forcedDecorative.AriaRole).toBeNull();
    expect(forcedDecorative.AriaLabel).toBeNull();
    expect(forcedDecorative.SizePx).toBe(20);
    expect(forcedDecorative.Classes).toContain('mj-icon-md');
  });

  it('resolves SVG paths for built-in icon slugs and falls back cleanly for unknown slugs', () => {
    expect(ResolveIconSvgPaths('check')).toEqual(['M5 13l4 4L19 7']);
    for (const slug of ['database', 'layers', 'users', 'star', 'dollar', 'clock', 'clipboard']) {
      expect(ResolveIconSvgPaths(slug)).not.toEqual(ResolveIconSvgPaths('circle'));
    }
    expect(ResolveIconSvgPaths('unknown-custom-icon')).toEqual(ResolveIconSvgPaths('circle'));
  });
});
