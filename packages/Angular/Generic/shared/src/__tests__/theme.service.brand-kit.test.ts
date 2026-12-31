import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ThemeEngine,
  type BrandKitResolvedSnapshot,
  type BrandKitResolver,
} from '@memberjunction/theme-engine';

/**
 * Exercises `ThemeService.RegisterBrandThemeWithBrandKit` against the REAL
 * `@memberjunction/theme-engine` (`ThemeEngine.ResolveThemeWithBrandKit`), verifying:
 *  - Brand Kit palette/typography/shape/density/logo overrides merge into the emitted overlay
 *  - Explicit theme overrides and logo URLs take precedence over Brand Kit defaults
 *  - Light/dark mode switching stays intact (Brand Kit overlay persists and dark-mode semantic
 *    brand tokens re-point to dark OKLCH primitives unless explicitly overridden)
 *  - Fallback behavior when BrandKitId is omitted, resolver returns null, or resolver throws
 */
const settingsState = { saved: undefined as string | undefined };

vi.mock('@memberjunction/core-entities', () => ({
  UserInfoEngine: {
    Instance: {
      GetSetting: () => settingsState.saved,
      SetSetting: vi.fn(async (_k: string, v: string) => {
        settingsState.saved = v;
        return true;
      }),
    },
  },
}));

import { PRELOAD_OVERLAY_CSS_KEY, PRELOAD_OVERLAY_KEY, ThemeService } from '../lib/theme.service';

let blobCounter = 0;

function makeBrandKitSnapshot(overrides: Partial<BrandKitResolvedSnapshot> = {}): BrandKitResolvedSnapshot {
  return {
    BrandKit: { ID: 'bk-acme', Name: 'Acme Primary Kit' },
    BrandKitVersion: { ID: 'bkv-3', VersionNumber: 3 },
    IsPinnedVersion: false,
    VersionNumber: 3,
    Style: {
      Palette: [
        { Name: 'Primary', Value: '#0F2A44' },
        { Name: 'Accent', Value: '#E86F3A' },
        { Name: 'Tertiary', Value: '#14B8A6' },
      ],
      Typography: [
        { Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' },
        { Role: 'Headline', FontFamily: 'Fraunces, serif' },
      ],
    },
    WebTokens: {
      BorderRadiusPx: 10,
      ButtonStyle: 'pill',
      Density: 'spacious',
    },
    AssetSnapshot: [
      {
        AssetID: 'asset-mark',
        FileID: 'file-mark',
        Name: 'Acme Mark',
        AssetType: 'LogoMark',
        IsPrimary: true,
        PublicURL: 'https://cdn.acme.example/mark.svg',
      },
      {
        AssetID: 'asset-wordmark',
        FileID: 'file-wordmark',
        Name: 'Acme Wordmark',
        AssetType: 'Logo',
        IsPrimary: false,
        PublicURL: 'https://cdn.acme.example/wordmark.svg',
      },
    ],
    ...overrides,
  };
}

async function applyBrand(service: ThemeService, id: string): Promise<void> {
  const pending = service.ApplyBrandOverlay(id);
  const link = document.head.querySelector(`link[data-mj-theme="${id}"]`) as HTMLLinkElement | null;
  link?.onload?.(new Event('load'));
  await pending;
}

describe('ThemeService.RegisterBrandThemeWithBrandKit', () => {
  beforeEach(() => {
    settingsState.saved = undefined;
    localStorage.clear();
    document.head.querySelectorAll('link[data-mj-theme], style[data-mj-brand-overlay-preload]').forEach((el) => el.remove());
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-overlay');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => `blob:test-brand-kit/${++blobCounter}`),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
  });

  afterEach(() => {
    ThemeEngine.ClearBrandKitResolver();
  });

  it('resolves Brand Kit tokens and logos via ThemeEngine.ResolveThemeWithBrandKit and persists overlay CSS', async () => {
    const snapshot = makeBrandKitSnapshot();
    const resolveMock = vi.fn().mockResolvedValue(snapshot);
    const resolver: BrandKitResolver = { ResolveBrandKit: resolveMock };
    ThemeEngine.RegisterBrandKitResolver(resolver);

    const service = new ThemeService();
    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-acme',
      Name: 'Acme Workspace',
      Seeds: JSON.stringify({ primary: '#0076b6' }),
      BrandKitId: 'bk-acme',
      Logos: { width: 32, height: 32 },
    });

    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock).toHaveBeenCalledWith({
      brandKitId: 'bk-acme',
      brandKitVersionId: undefined,
    });
    expect(resolved.brandKit).toBe(snapshot);
    expect(resolved.seeds.primary).toBe('#0f2a44');
    expect(resolved.seeds.accent).toBe('#e86f3a');
    expect(resolved.logos.lightMarkURL).toBe('https://cdn.acme.example/mark.svg');
    expect(resolved.logos.wordmarkURL).toBe('https://cdn.acme.example/wordmark.svg');
    expect(resolved.overlayCss).toContain('[data-theme-overlay="theme-acme"]');
    expect(resolved.overlayCss).toContain('--mj-brand-primary: #0f2a44;');
    expect(resolved.overlayCss).toContain('--mj-radius-control: 9999px;');
    expect(resolved.overlayCss).toContain('--mj-control-height-md: 48px;');
    expect(resolved.overlayCss).toContain('--mj-logo-width: 32px;');
    expect(resolved.overlayCss).toContain('--mj-logo-height: 32px;');

    await applyBrand(service, 'theme-acme');
    expect(document.documentElement.getAttribute('data-theme-overlay')).toBe('theme-acme');
    expect(localStorage.getItem(PRELOAD_OVERLAY_KEY)).toBe('theme-acme');
    const persisted = JSON.parse(localStorage.getItem(PRELOAD_OVERLAY_CSS_KEY) ?? 'null') as { id: string; css: string };
    expect(persisted.id).toBe('theme-acme');
    expect(persisted.css).toContain('--mj-brand-primary: #0f2a44;');
  });

  it('preserves light/dark mode switching and dark-mode semantic contrast when a Brand Kit is active', async () => {
    const resolveMock = vi.fn().mockResolvedValue(makeBrandKitSnapshot());
    const service = new ThemeService();

    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-acme-mode',
      Name: 'Acme Mode Test',
      Seeds: { primary: '#0076b6' },
      BrandKitId: 'bk-acme',
      BrandKitResolver: { ResolveBrandKit: resolveMock },
    });

    // Brand Kit semantic brand colors re-point to dark OKLCH ramp primitives under [data-theme="dark"]
    expect(resolved.overlayCss).toContain('[data-theme-overlay="theme-acme-mode"][data-theme="dark"]');
    expect(resolved.overlayCss).toContain('--mj-brand-primary: var(--mj-color-brand-400);');
    expect(resolved.overlayCss).toContain('--mj-brand-accent: var(--mj-color-accent-300);');
    expect(resolved.overlayCss).toContain('--mj-brand-tertiary: var(--mj-color-tertiary-400);');

    await service.Initialize();
    await applyBrand(service, 'theme-acme-mode');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(document.documentElement.getAttribute('data-theme-overlay')).toBe('theme-acme-mode');

    // Switching to dark mode sets data-theme="dark" while preserving the Brand Kit overlay
    await service.SetTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme-overlay')).toBe('theme-acme-mode');

    // Switching back to light mode removes data-theme while preserving the Brand Kit overlay
    await service.SetTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(document.documentElement.getAttribute('data-theme-overlay')).toBe('theme-acme-mode');
  });

  it('lets explicit theme Overrides and Logos win over Brand Kit defaults, including in dark mode', async () => {
    const resolveMock = vi.fn().mockResolvedValue(makeBrandKitSnapshot());
    const service = new ThemeService();

    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-override',
      Name: 'Acme Override',
      Seeds: { primary: '#0076b6' },
      Overrides: JSON.stringify({ '--mj-brand-primary': '#112233' }),
      Logos: { lightMarkURL: 'https://cdn.acme.example/custom-mark.svg' },
      BrandKitId: 'bk-acme',
      BrandKitVersionId: 'bkv-pinned-1',
      BrandKitResolver: { ResolveBrandKit: resolveMock },
    });

    expect(resolveMock).toHaveBeenCalledWith({
      brandKitId: 'bk-acme',
      brandKitVersionId: 'bkv-pinned-1',
    });
    expect(resolved.overrides['--mj-brand-primary']).toBe('#112233');
    expect(resolved.logos.lightMarkURL).toBe('https://cdn.acme.example/custom-mark.svg');
    expect(resolved.logos.wordmarkURL).toBe('https://cdn.acme.example/wordmark.svg');
    // Explicitly overridden --mj-brand-primary is NOT re-pointed in the dark-mode patch block,
    // while BrandKit-only --mj-brand-accent still re-points for dark mode (alongside the logo plate dark block).
    const darkBlocks = resolved.overlayCss
      .split('[data-theme-overlay="theme-override"][data-theme="dark"]')
      .slice(1)
      .join('\n');
    expect(darkBlocks).not.toContain('--mj-brand-primary');
    expect(darkBlocks).toContain('--mj-brand-accent: var(--mj-color-accent-300);');
  });

  it('preserves pure seed behavior and skips BrandKitResolver when BrandKitId is absent', async () => {
    const resolveMock = vi.fn();
    ThemeEngine.RegisterBrandKitResolver({ ResolveBrandKit: resolveMock });

    const service = new ThemeService();
    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-plain',
      Name: 'Plain Theme',
      Seeds: JSON.stringify({ primary: '#2563eb', radius: 6 }),
      BrandKitId: null,
    });

    expect(resolveMock).not.toHaveBeenCalled();
    expect(resolved.brandKit).toBeNull();
    expect(resolved.seeds.primary).toBe('#2563eb');
    expect(resolved.overlayCss).not.toContain('[data-theme-overlay="theme-plain"][data-theme="dark"]');
  });

  it('falls back cleanly to pure theme seeds when BrandKitResolver throws or returns null', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const failingResolver: BrandKitResolver = {
        ResolveBrandKit: vi.fn().mockRejectedValue(new Error('network unavailable')),
      };
      const service = new ThemeService();
      const fromError = await service.RegisterBrandThemeWithBrandKit({
        Id: 'theme-fallback-err',
        Name: 'Fallback Error',
        Seeds: JSON.stringify({ primary: '#0f766e' }),
        BrandKitId: 'bk-acme',
        BrandKitResolver: failingResolver,
      });

      expect(fromError.brandKit).toBeNull();
      expect(fromError.seeds.primary).toBe('#0f766e');
      expect(fromError.overlayCss).toContain('[data-theme-overlay="theme-fallback-err"]');
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const nullResolver: BrandKitResolver = {
        ResolveBrandKit: vi.fn().mockResolvedValue(null),
      };
      const fromNull = await service.RegisterBrandThemeWithBrandKit({
        Id: 'theme-fallback-null',
        Name: 'Fallback Null',
        Seeds: JSON.stringify({ primary: '#7c3aed' }),
        BrandKitId: 'bk-missing',
        BrandKitResolver: nullResolver,
      });
      expect(fromNull.brandKit).toBeNull();
      expect(fromNull.seeds.primary).toBe('#7c3aed');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('falls back to pure theme seeds when an unpinned Brand Kit snapshot has Status Inactive', async () => {
    const inactiveSnapshot = makeBrandKitSnapshot({
      BrandKit: { ID: 'bk-acme', Name: 'Acme Retired Kit', Status: 'Inactive' } as BrandKitResolvedSnapshot['BrandKit'],
    });
    const service = new ThemeService();
    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-inactive-bk',
      Name: 'Theme With Inactive Kit',
      Seeds: { primary: '#2563eb' },
      BrandKitId: 'bk-acme',
      BrandKitResolver: { ResolveBrandKit: vi.fn().mockResolvedValue(inactiveSnapshot) },
    });

    expect(resolved.brandKit).toBeNull();
    expect(resolved.seeds.primary).toBe('#2563eb');
  });

  it('falls back to pure theme seeds when an unpinned Brand Kit belongs to an Inactive or Archived Brand, but allows pinned versions', async () => {
    const archivedBrandSnapshot = {
      ...makeBrandKitSnapshot({
        BrandKit: { ID: 'bk-acme', Name: 'Acme Kit', Status: 'Active' } as BrandKitResolvedSnapshot['BrandKit'],
      }),
      Brand: { ID: 'brand-acme', Name: 'Archived Brand', Status: 'Archived' },
    } as BrandKitResolvedSnapshot;

    ThemeEngine.RegisterBrandKitResolver({
      ResolveBrandKit: vi.fn().mockResolvedValue(archivedBrandSnapshot),
    });

    const service = new ThemeService();
    const unpinned = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-archived-brand',
      Name: 'Theme With Archived Brand',
      Seeds: { primary: '#2563eb' },
      BrandKitId: 'bk-acme',
    });
    expect(unpinned.brandKit).toBeNull();
    expect(unpinned.seeds.primary).toBe('#2563eb');

    const pinned = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-pinned-version',
      Name: 'Pinned Historical Version',
      Seeds: { primary: '#2563eb' },
      BrandKitId: 'bk-acme',
      BrandKitVersionId: 'bkv-3',
    });
    expect(pinned.brandKit).toBe(archivedBrandSnapshot);
    expect(pinned.seeds.primary).toBe('#0f2a44');
  });

  it('omits non-finite or non-positive logo geometry and ignores blank/array overrides when emitting dark-mode re-points', async () => {
    const service = new ThemeService();
    const resolved = await service.RegisterBrandThemeWithBrandKit({
      Id: 'theme-sanitized-geometry',
      Name: 'Sanitized Geometry',
      Seeds: { primary: '#0076b6' },
      BrandKitId: 'bk-acme',
      Logos: { width: Number.NaN, height: -24 },
      Overrides: JSON.stringify({ '--mj-brand-primary': '   ' }),
      BrandKitResolver: { ResolveBrandKit: vi.fn().mockResolvedValue(makeBrandKitSnapshot()) },
    });

    expect(resolved.overlayCss).not.toContain('--mj-logo-width');
    expect(resolved.overlayCss).not.toContain('--mj-logo-height');
    expect(resolved.overlayCss).not.toContain('NaNpx');
    expect(resolved.overlayCss).toContain('--mj-brand-primary: var(--mj-color-brand-400);');
  });
});
