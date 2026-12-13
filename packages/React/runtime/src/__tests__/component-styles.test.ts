import { describe, it, expect, afterEach } from 'vitest';
import { ComponentStyles, StyleOverrides } from '@memberjunction/interactive-component-types';
import { SetupStyles, BuildStylesFromTheme, ApplyStyleOverrides } from '../utilities/component-styles';

/**
 * Installs a `getComputedStyle` stub resolving the given token map, so the theme
 * bridge can be exercised in the node test environment (which has no DOM).
 * Returns a throwaway element to pass as the bridge's `root`.
 */
function stubTheme(tokens: Record<string, string>): Element {
  (globalThis as Record<string, unknown>).getComputedStyle = () => ({
    getPropertyValue: (token: string) => tokens[token] ?? '',
  });
  return {} as Element;
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).getComputedStyle;
});

describe('SetupStyles visualization defaults', () => {
  it('ships a multi-stop sequential ramp', () => {
    const scale = SetupStyles().sequentialScale;
    expect(scale && scale.length).toBeGreaterThan(1);
  });

  it('ships a diverging ramp with both endpoints', () => {
    const diverging = SetupStyles().divergingScale;
    expect(diverging?.low).toBeTruthy();
    expect(diverging?.high).toBeTruthy();
  });
});

describe('SetupStyles overlay and status defaults', () => {
  it('ships an overlay scrim and status text/border colors', () => {
    const colors = SetupStyles().colors;
    expect(colors.overlay).toBeTruthy();
    for (const key of [
      'successText', 'successBorder',
      'warningText', 'warningBorder',
      'errorText', 'errorBorder',
      'infoText', 'infoBorder',
    ]) {
      expect(colors[key]).toBeTruthy();
    }
  });
});

describe('BuildStylesFromTheme visualization ramps', () => {
  it('populates both ramps from --mj-viz-seq-* / --mj-viz-div-* tokens', () => {
    const root = stubTheme({
      '--mj-viz-seq-1': '#eef', '--mj-viz-seq-2': '#99f', '--mj-viz-seq-3': '#22a',
      '--mj-viz-div-low': '#c00', '--mj-viz-div-mid': '#eee', '--mj-viz-div-high': '#0c0',
    });

    const styles = BuildStylesFromTheme(root);

    expect(styles.sequentialScale).toEqual(['#eef', '#99f', '#22a']);
    expect(styles.divergingScale).toEqual({ low: '#c00', mid: '#eee', high: '#0c0' });
  });

  it('omits mid when the theme does not define it', () => {
    const root = stubTheme({ '--mj-viz-div-low': '#c00', '--mj-viz-div-high': '#0c0' });

    expect(BuildStylesFromTheme(root).divergingScale).toEqual({ low: '#c00', high: '#0c0' });
  });

  it('keeps the default ramp when only one sequential stop resolves', () => {
    // A single stop cannot be interpolated, so a partially-themed page should
    // fall back rather than render a one-color "ramp".
    const root = stubTheme({ '--mj-viz-seq-1': '#eef' });

    expect(BuildStylesFromTheme(root).sequentialScale).toEqual(SetupStyles().sequentialScale);
  });

  it('keeps the default diverging ramp when an endpoint is missing', () => {
    const root = stubTheme({ '--mj-viz-div-low': '#c00' });

    expect(BuildStylesFromTheme(root).divergingScale).toEqual(SetupStyles().divergingScale);
  });
});

describe('BuildStylesFromTheme overlay and status bridging', () => {
  it('bridges the overlay scrim from --mj-bg-overlay', () => {
    const root = stubTheme({ '--mj-bg-overlay': 'rgba(15, 23, 42, 0.5)' });

    expect(BuildStylesFromTheme(root).colors.overlay).toBe('rgba(15, 23, 42, 0.5)');
  });

  it('bridges status text and border tokens', () => {
    const root = stubTheme({
      '--mj-status-success-text': '#0a7d43',
      '--mj-status-error-border': '#f5c2c0',
    });

    const styles = BuildStylesFromTheme(root);

    expect(styles.colors.successText).toBe('#0a7d43');
    expect(styles.colors.errorBorder).toBe('#f5c2c0');
  });

  it('bridges the secondary palette from --mj-brand-secondary tokens', () => {
    const root = stubTheme({
      '--mj-brand-secondary': '#092340',
      '--mj-brand-secondary-hover': '#004a71',
    });

    const styles = BuildStylesFromTheme(root);

    expect(styles.colors.secondary).toBe('#092340');
    expect(styles.colors.secondaryHover).toBe('#004a71');
  });

  it('keeps the defaults when the tokens are absent', () => {
    const root = stubTheme({});
    const styles = BuildStylesFromTheme(root);
    const defaults = SetupStyles().colors;

    expect(styles.colors.overlay).toBe(defaults.overlay);
    expect(styles.colors.warningText).toBe(defaults.warningText);
  });
});

describe('ApplyStyleOverrides', () => {
  const base = (): ComponentStyles => SetupStyles();
  const userRequest = (partial: Partial<StyleOverrides>): StyleOverrides =>
    ({ ...partial, source: 'user-request' });

  it('returns the base untouched when there are no overrides', () => {
    const input = base();
    expect(ApplyStyleOverrides(input, undefined)).toBe(input);
  });

  it('returns the base untouched when no slot carries a usable value', () => {
    const input = base();
    expect(ApplyStyleOverrides(input, userRequest({ chartPalette: [] }))).toBe(input);
  });

  it('replaces the chart palette with the requested colors', () => {
    const styles = ApplyStyleOverrides(base(), userRequest({ chartPalette: ['#00f', '#fc0'] }));
    expect(styles.chartPalette).toEqual(['#00f', '#fc0']);
  });

  it('replaces the diverging ramp for a red-to-green request', () => {
    const styles = ApplyStyleOverrides(base(), userRequest({ divergingScale: { low: '#f00', high: '#0f0' } }));
    expect(styles.divergingScale).toEqual({ low: '#f00', high: '#0f0' });
  });

  it('ignores a diverging override missing an endpoint', () => {
    const overrides = userRequest({ divergingScale: { low: '#f00', high: '' } });
    expect(ApplyStyleOverrides(base(), overrides).divergingScale).toEqual(SetupStyles().divergingScale);
  });

  it('ignores a single-stop sequential override', () => {
    const styles = ApplyStyleOverrides(base(), userRequest({ sequentialScale: ['#00f'] }));
    expect(styles.sequentialScale).toEqual(SetupStyles().sequentialScale);
  });

  it('leaves non-visualization tokens alone', () => {
    const input = base();
    const styles = ApplyStyleOverrides(input, userRequest({ chartPalette: ['#00f'] }));
    expect(styles.colors.primary).toBe(input.colors.primary);
    expect(styles.typography.fontFamily).toBe(input.typography.fontFamily);
  });

  it('does not mutate the base styles', () => {
    const input = base();
    const original = [...(input.chartPalette ?? [])];
    ApplyStyleOverrides(input, userRequest({ chartPalette: ['#00f', '#fc0'] }));
    expect(input.chartPalette).toEqual(original);
  });

  it('applies overrides over theme-bridged styles, not just defaults', () => {
    const root = stubTheme({ '--mj-viz-1': '#111', '--mj-viz-2': '#222' });
    const themed = BuildStylesFromTheme(root);

    const styles = ApplyStyleOverrides(themed, userRequest({ chartPalette: ['#00f'] }));

    expect(styles.chartPalette).toEqual(['#00f']);
    // The theme still supplies everything the user did not ask about.
    expect(styles.colors.primary).toBe(themed.colors.primary);
  });
});

describe('ApplyStyleOverrides fontScale', () => {
  const orgDefault = (partial: Partial<StyleOverrides>): StyleOverrides =>
    ({ ...partial, source: 'organization-default' });

  it('scales every fontSize token up together for large', () => {
    // The point of doing this here rather than in the generator: one factor, whole ladder.
    const styles = ApplyStyleOverrides(SetupStyles(), orgDefault({ fontScale: 'large' }));
    expect(styles.typography.fontSize).toEqual({
      xs: '14px', sm: '15px', md: '18px', lg: '20px', xl: '25px', xxl: '30px', xxxl: '40px',
    });
  });

  it('scales every fontSize token down together for small', () => {
    const styles = ApplyStyleOverrides(SetupStyles(), orgDefault({ fontScale: 'small' }));
    expect(styles.typography.fontSize).toEqual({
      xs: '10px', sm: '11px', md: '12px', lg: '14px', xl: '18px', xxl: '21px', xxxl: '28px',
    });
  });

  it('treats normal as no override at all', () => {
    const input = SetupStyles();
    expect(ApplyStyleOverrides(input, orgDefault({ fontScale: 'normal' }))).toBe(input);
  });

  it('ignores an unrecognized scale rather than guessing a factor', () => {
    const input = SetupStyles();
    const overrides = orgDefault({ fontScale: 'huge' as unknown as 'large' });
    expect(ApplyStyleOverrides(input, overrides)).toBe(input);
  });

  it('holds a floor so small cannot render text illegible', () => {
    const base = SetupStyles();
    base.typography.fontSize = { xs: '9px', sm: '12px', md: '14px', lg: '16px', xl: '20px' };
    const styles = ApplyStyleOverrides(base, orgDefault({ fontScale: 'small' }));
    expect(styles.typography.fontSize.xs).toBe('10px');
  });

  it('leaves sizes not expressed in px alone rather than guessing', () => {
    const base = SetupStyles();
    base.typography.fontSize = { sm: '0.875rem', md: '14px', lg: 'clamp(1rem, 2vw, 2rem)', xl: '20px' };
    const styles = ApplyStyleOverrides(base, orgDefault({ fontScale: 'large' }));
    expect(styles.typography.fontSize).toEqual({
      sm: '0.875rem', md: '18px', lg: 'clamp(1rem, 2vw, 2rem)', xl: '25px',
    });
  });

  it('keeps fontFamily, weights, spacing and colors untouched', () => {
    const input = SetupStyles();
    const styles = ApplyStyleOverrides(input, orgDefault({ fontScale: 'large' }));
    expect(styles.typography.fontFamily).toBe(input.typography.fontFamily);
    expect(styles.typography.fontWeight).toEqual(input.typography.fontWeight);
    expect(styles.spacing).toEqual(input.spacing);
    expect(styles.colors.primary).toBe(input.colors.primary);
  });

  it('does not mutate the base ladder', () => {
    const input = SetupStyles();
    ApplyStyleOverrides(input, orgDefault({ fontScale: 'large' }));
    expect(input.typography.fontSize.md).toBe('14px');
  });

  it('combines with a color override in one pass', () => {
    const styles = ApplyStyleOverrides(
      SetupStyles(), orgDefault({ fontScale: 'small', chartPalette: ['#00f', '#fc0'] }));
    expect(styles.chartPalette).toEqual(['#00f', '#fc0']);
    expect(styles.typography.fontSize.md).toBe('12px');
  });
});

describe('BuildStylesFromTheme — token reader', () => {
  it('reads tokens through a supplied function when there is no DOM', () => {
    // React Native holds the same `--mj-*` VALUES but has no stylesheet to read them from. The
    // mapping is shared so a native surface and a browser cannot derive different ComponentStyles
    // from the same theme.
    const tokens: Record<string, string> = {
      '--mj-brand-primary': '#0076b6',
      '--mj-bg-page': '#f8fafc',
      '--mj-text-primary': '#1e293b',
    };
    const styles = BuildStylesFromTheme((t) => tokens[t]);
    expect(styles.colors.primary).toBe('#0076b6');
    expect(styles.colors.background).toBe('#f8fafc');
    expect(styles.colors.text).toBe('#1e293b');
  });

  it('keeps the default for any token the reader does not define', () => {
    const defaults = SetupStyles();
    const styles = BuildStylesFromTheme((t) => (t === '--mj-brand-primary' ? '#ff0000' : undefined));
    expect(styles.colors.primary).toBe('#ff0000');
    expect(styles.colors.secondary).toBe(defaults.colors.secondary);
  });

  it('builds a chart palette from the viz tokens a reader exposes', () => {
    const styles = BuildStylesFromTheme((t) => {
      const m = /^--mj-viz-(\d+)$/.exec(t);
      return m && Number(m[1]) <= 3 ? `#00000${m[1]}` : undefined;
    });
    expect(styles.chartPalette).toEqual(['#000001', '#000002', '#000003']);
  });

  it('still returns defaults when given nothing and there is no DOM', () => {
    expect(BuildStylesFromTheme().colors.primary).toBe(SetupStyles().colors.primary);
  });
});

describe('BuildStylesFromTheme — non-colour and container surface contrast tokens', () => {
  it('bridges font family, type scale, font weights, and line heights from --mj-* tokens', () => {
    const tokens: Record<string, string> = {
      '--mj-font-family': '"Space Grotesk", sans-serif',
      '--mj-text-xs': '11px',
      '--mj-text-sm': '13px',
      '--mj-text-base': '15px',
      '--mj-text-lg': '18px',
      '--mj-text-xl': '22px',
      '--mj-text-2xl': '28px',
      '--mj-text-3xl': '36px',
      '--mj-font-normal': '400',
      '--mj-font-medium': '500',
      '--mj-font-semibold': '600',
      '--mj-font-bold': '700',
      '--mj-leading-tight': '1.2',
      '--mj-leading-normal': '1.5',
      '--mj-leading-relaxed': '1.8',
    };

    const styles = BuildStylesFromTheme((t) => tokens[t]);

    expect(styles.typography.fontFamily).toBe('"Space Grotesk", sans-serif');
    expect(styles.typography.fontSize).toEqual({
      xs: '11px',
      sm: '13px',
      md: '15px',
      lg: '18px',
      xl: '22px',
      xxl: '28px',
      xxxl: '36px',
    });
    expect(styles.typography.fontWeight?.semibold).toBe('600');
    expect(styles.typography.lineHeight?.relaxed).toBe('1.8');
  });

  it('bridges border radii, shadows, and spacing tokens while keeping absent slots on defaults', () => {
    const defaults = SetupStyles();
    const tokens: Record<string, string> = {
      '--mj-radius-sm': '4px',
      '--mj-radius-md': '10px',
      '--mj-radius-lg': '16px',
      '--mj-shadow-sm': '0 1px 3px rgba(0, 0, 0, 0.12)',
      '--mj-shadow-md': '0 6px 14px rgba(0, 0, 0, 0.18)',
      '--mj-space-1': '4px',
      '--mj-space-2': '10px',
      '--mj-space-4': '18px',
      '--mj-space-6': '26px',
    };

    const styles = BuildStylesFromTheme((t) => tokens[t]);

    expect(styles.borders.radius).toEqual({
      ...(defaults.borders.radius as Record<string, string>),
      sm: '4px',
      md: '10px',
      lg: '16px',
    });
    expect(styles.shadows?.sm).toBe('0 1px 3px rgba(0, 0, 0, 0.12)');
    expect(styles.shadows?.md).toBe('0 6px 14px rgba(0, 0, 0, 0.18)');
    expect(styles.shadows?.lg).toBe(defaults.shadows?.lg);
    expect(styles.spacing.sm).toBe('10px');
    expect(styles.spacing.md).toBe('18px');
    expect(styles.spacing.xl).toBe(defaults.spacing.xl);
  });

  it('bridges container surface contrast tokens for DataGrid and SimpleChart', () => {
    const tokens: Record<string, string> = {
      '--mj-bg-surface-elevated': '#1e293b',
      '--mj-bg-surface-card': '#253347',
      '--mj-bg-surface-sunken': '#020617',
      '--mj-border-strong': '#475569',
      '--mj-surface-elevated-bg': '#334155',
      '--mj-surface-elevated-border': '#475569',
      '--mj-surface-elevated-text-secondary': '#e2e8f0',
      '--mj-surface-elevated-text-muted': '#cbd5e1',
      '--mj-surface-sunken-bg': '#020617',
      '--mj-surface-sunken-text-secondary': '#cbd5e1',
      '--mj-surface-sunken-text-muted': '#94a3b8',
    };

    const styles = BuildStylesFromTheme((t) => tokens[t]);

    expect(styles.colors.surfaceElevated).toBe('#1e293b');
    expect(styles.colors.surfaceCard).toBe('#253347');
    expect(styles.colors.surfaceSunken).toBe('#020617');
    expect(styles.colors.borderStrong).toBe('#475569');
    expect(styles.colors.surfaceElevatedBg).toBe('#334155');
    expect(styles.colors.surfaceElevatedTextSecondary).toBe('#e2e8f0');
    expect(styles.colors.surfaceElevatedTextMuted).toBe('#cbd5e1');
    expect(styles.colors.surfaceSunkenTextSecondary).toBe('#cbd5e1');
  });

  it('applies container-scoped .mj-surface-elevated contrast overrides when reading from a container Element', () => {
    const tokens: Record<string, string> = {
      '--mj-bg-surface': '#1e293b',
      '--mj-text-secondary': '#cbd5e1',
      '--mj-text-muted': '#94a3b8',
      '--mj-surface-elevated-bg': '#334155',
      '--mj-surface-elevated-border': '#475569',
      '--mj-surface-elevated-text-secondary': '#e2e8f0',
      '--mj-surface-elevated-text-muted': '#cbd5e1',
      '--mj-surface-elevated-text-link': '#80c3e1',
    };
    (globalThis as Record<string, unknown>).getComputedStyle = () => ({
      getPropertyValue: (token: string) => tokens[token] ?? '',
    });
    const fakeContainerElement = {
      classList: {
        contains: (cls: string) => cls === 'mj-surface-elevated',
      },
    };

    const styles = BuildStylesFromTheme(fakeContainerElement);

    expect(styles.colors.surface).toBe('#334155');
    expect(styles.colors.border).toBe('#475569');
    expect(styles.colors.textSecondary).toBe('#e2e8f0');
    expect(styles.colors.textTertiary).toBe('#cbd5e1');
    expect(styles.colors.link).toBe('#80c3e1');
  });
});
