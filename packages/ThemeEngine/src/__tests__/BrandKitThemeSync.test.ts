import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MJ_DEFAULT_SEEDS,
  ThemeEngine,
  type BrandKitResolvedSnapshot,
  type BrandKitResolver,
  type BrandKitStyleSnapshot,
  type ThemeBrandKitInput,
} from '../index.js';

function makeBrandKitSnapshot(overrides: Partial<BrandKitResolvedSnapshot> = {}): BrandKitResolvedSnapshot {
  return {
    BrandKit: { ID: 'bk-1', Name: 'Acme Primary' },
    BrandKitVersion: { ID: 'bkv-2', VersionNumber: 2 },
    IsPinnedVersion: false,
    VersionNumber: 2,
    Style: {
      Palette: [
        { Name: 'Primary', Value: '#8B5CF6' },
        { Name: 'Accent', Value: '#EC4899' },
        { Name: 'Tertiary', Value: '#14B8A6' },
        { Name: 'Secondary', Value: '#1E1B4B' },
      ],
      Typography: [
        { Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' },
        { Role: 'Headline', FontFamily: 'Fraunces, serif' },
        { Role: 'Monospace', FontFamily: 'Fira Code, monospace' },
      ],
    },
    WebTokens: {
      BorderRadiusPx: 12,
      ButtonStyle: 'pill',
      Density: 'spacious',
    },
    AssetSnapshot: [
      {
        AssetID: 'a-wordmark',
        FileID: 'f-wordmark',
        Name: 'Acme Wordmark',
        AssetType: 'Logo',
        IsPrimary: false,
        PublicURL: 'https://cdn.example.com/acme-wordmark.svg',
      },
      {
        AssetID: 'a-mark',
        FileID: 'f-mark',
        Name: 'Acme Mark',
        AssetType: 'LogoMark',
        IsPrimary: true,
        PublicURL: 'https://cdn.example.com/acme-mark.svg',
      },
    ],
    ...overrides,
  };
}

describe('ThemeEngine BrandKit sync', () => {
  afterEach(() => {
    ThemeEngine.ClearBrandKitResolver();
  });

  it('calls BrandKitEngine.ResolveBrandKit when Theme.BrandKitID is set and imports deterministic semantic CSS token overrides', async () => {
    const snapshot = makeBrandKitSnapshot();
    const resolveMock = vi.fn().mockResolvedValue(snapshot);
    const resolver: BrandKitResolver = { ResolveBrandKit: resolveMock };
    ThemeEngine.RegisterBrandKitResolver(resolver);

    const theme: ThemeBrandKitInput = {
      ID: 'theme-acme',
      Name: 'Acme Brand Theme',
      Seeds: JSON.stringify(MJ_DEFAULT_SEEDS),
      BrandKitID: 'bk-1',
    };

    const result = await ThemeEngine.ResolveThemeWithBrandKit(theme);

    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock).toHaveBeenCalledWith({
      brandKitId: 'bk-1',
      brandKitVersionId: undefined,
    });
    expect(result.brandKit).toBe(snapshot);
    expect(result.seeds.primary).toBe('#8b5cf6');
    expect(result.seeds.accent).toBe('#ec4899');
    expect(result.seeds.tertiary).toBe('#14b8a6');
    expect(result.seeds.radius).toBe(12);
    expect(result.brandKitOverrides).toEqual({
      '--mj-brand-accent': '#ec4899',
      '--mj-brand-primary': '#8b5cf6',
      '--mj-brand-secondary': '#1e1b4b',
      '--mj-brand-tertiary': '#14b8a6',
      '--mj-control-height-md': '48px',
      '--mj-font-family': 'Plus Jakarta Sans, sans-serif',
      '--mj-font-family-display': 'Fraunces, serif',
      '--mj-font-family-mono': 'Fira Code, monospace',
      '--mj-radius-2xl': '36px',
      '--mj-radius-control': '9999px',
      '--mj-radius-lg': '18px',
      '--mj-radius-md': '12px',
      '--mj-radius-sm': '6px',
      '--mj-radius-xl': '24px',
    });
    expect(result.logos).toEqual({
      lightMarkURL: 'https://cdn.example.com/acme-mark.svg',
      wordmarkURL: 'https://cdn.example.com/acme-wordmark.svg',
    });
    expect(result.overlayCss).toContain('[data-theme-overlay="theme-acme"]');
    expect(result.overlayCss).toContain('--mj-brand-primary: #8b5cf6;');
    expect(result.overlayCss).toContain('--mj-radius-control: 9999px;');
    expect(result.overlayCss).toContain('--mj-logo-mark: url("https://cdn.example.com/acme-mark.svg");');

    // Deterministic across repeated runs
    const repeat = await ThemeEngine.ResolveThemeWithBrandKit(theme);
    expect(repeat.overlayCss).toBe(result.overlayCss);
    expect(Object.keys(repeat.brandKitOverrides)).toEqual(Object.keys(result.brandKitOverrides));
  });

  it('lets explicit Theme.Overrides and Theme logo URLs win over BrandKit defaults while passing pinned brandKitVersionId', async () => {
    const resolveMock = vi.fn().mockResolvedValue(makeBrandKitSnapshot());
    const theme: ThemeBrandKitInput = {
      ID: 'theme-pinned',
      Seeds: MJ_DEFAULT_SEEDS,
      BrandKitID: 'bk-1',
      Overrides: JSON.stringify({ '--mj-brand-primary': '#000000' }),
      LightMarkURL: 'https://cdn.example.com/custom-override.svg',
    };

    const result = await ThemeEngine.ResolveThemeWithBrandKit(theme, {
      brandKitResolver: { ResolveBrandKit: resolveMock },
      brandKitVersionId: 'bkv-1',
    });

    expect(resolveMock).toHaveBeenCalledWith({
      brandKitId: 'bk-1',
      brandKitVersionId: 'bkv-1',
    });
    expect(result.overrides['--mj-brand-primary']).toBe('#000000');
    expect(result.overrides['--mj-brand-accent']).toBe('#ec4899');
    expect(result.logos.lightMarkURL).toBe('https://cdn.example.com/custom-override.svg');
    expect(result.logos.wordmarkURL).toBe('https://cdn.example.com/acme-wordmark.svg');
  });

  it('does not break themes lacking BrandKitID and does not call BrandKitResolver', async () => {
    const resolveMock = vi.fn();
    ThemeEngine.RegisterBrandKitResolver({ ResolveBrandKit: resolveMock });

    const theme: ThemeBrandKitInput = {
      ID: 'theme-plain',
      Name: 'Plain Theme',
      Seeds: JSON.stringify({ primary: '#0f766e', radius: 6 }),
      Overrides: { '--mj-border-focus': '#14b8a6' },
      BrandKitID: null,
    };

    const result = await ThemeEngine.ResolveThemeWithBrandKit(theme);

    expect(resolveMock).not.toHaveBeenCalled();
    expect(result.brandKit).toBeNull();
    expect(result.brandKitOverrides).toEqual({});
    expect(result.overrides).toEqual({ '--mj-border-focus': '#14b8a6' });
    expect(result.seeds.primary).toBe('#0f766e');
    expect(result.overlayCss).toContain('[data-theme-overlay="theme-plain"]');
    expect(result.overlayCss).toContain('--mj-border-focus: #14b8a6;');
  });

  it('gracefully handles missing BrandKit or null resolver when Theme.BrandKitID is set', async () => {
    const resolveMock = vi.fn().mockResolvedValue(null);
    const theme: ThemeBrandKitInput = {
      ID: 'theme-missing-bk',
      Seeds: MJ_DEFAULT_SEEDS,
      BrandKitID: 'bk-missing',
    };

    const withNullResult = await ThemeEngine.ResolveThemeWithBrandKit(theme, {
      brandKitResolver: { ResolveBrandKit: resolveMock },
    });
    expect(withNullResult.brandKit).toBeNull();
    expect(withNullResult.brandKitOverrides).toEqual({});
    expect(withNullResult.seeds.primary).toBe(MJ_DEFAULT_SEEDS.primary);

    const withNoResolver = await ThemeEngine.ResolveThemeWithBrandKit(theme);
    expect(withNoResolver.brandKit).toBeNull();
    expect(withNoResolver.brandKitOverrides).toEqual({});
  });

  it('sanitizes unsafe hex, font, and logo URL inputs from BrandKit snapshots', () => {
    const derived = ThemeEngine.DeriveBrandKitTokenOverrides({
      Style: {
        Palette: [
          { Name: 'Primary', Value: 'red; } body { display: none' },
          { Name: 'Accent', Value: '#123456' },
        ],
        Typography: [
          { Role: 'Body', FontFamily: 'Inter; } * { color: red' },
          { Role: 'Monospace', FontFamily: 'JetBrains Mono, monospace' },
        ],
      },
      WebTokens: {
        BorderRadiusPx: 999,
        ButtonStyle: 'square',
        Density: 'compact',
      },
      AssetSnapshot: [
        {
          AssetID: 'bad',
          FileID: 'f-bad',
          Name: 'XSS Logo',
          AssetType: 'LogoMark',
          IsPrimary: true,
          PublicURL: 'javascript:alert(1)',
        },
      ],
    });

    expect(derived.seedsPatch.primary).toBeUndefined();
    expect(derived.seedsPatch.accent).toBe('#123456');
    expect(derived.seedsPatch.fontFamily).toBeUndefined();
    expect(derived.seedsPatch.fontFamilyMono).toBe('JetBrains Mono, monospace');
    expect(derived.seedsPatch.radius).toBe(64);
    expect(derived.semanticOverrides['--mj-brand-primary']).toBeUndefined();
    expect(derived.semanticOverrides['--mj-radius-control']).toBe('0px');
    expect(derived.semanticOverrides['--mj-control-height-md']).toBe('32px');
    expect(derived.logos).toEqual({});
  });

  it('rejects 8-digit hex colors and handles malformed Palette/Typography shapes without crashing ResolveThemeWithBrandKit', async () => {
    const parseStyle = (json: string): BrandKitStyleSnapshot => JSON.parse(json) as BrandKitStyleSnapshot;
    const malformedSnapshots: Array<Partial<BrandKitResolvedSnapshot>> = [
      {
        Style: {
          Palette: [
            { Name: 'Primary', Value: '#abcdef88' },
            { Name: 'Accent', Value: '#123456' },
          ],
          Typography: [],
        },
      },
      {
        Style: parseStyle('{"Palette":[null],"Typography":[null]}'),
      },
      {
        Style: parseStyle('{"Palette":{},"Typography":{}}'),
      },
    ];

    for (const partial of malformedSnapshots) {
      const snapshot = makeBrandKitSnapshot(partial);
      const result = await ThemeEngine.ResolveThemeWithBrandKit(
        {
          ID: 'theme-malformed-bk',
          Seeds: JSON.stringify({ primary: '#abcdef88', accent: '#abcdef88' }),
          BrandKitID: 'bk-1',
        },
        {
          brandKitResolver: { ResolveBrandKit: vi.fn().mockResolvedValue(snapshot) },
        },
      );
      expect(result.overlayCss).toContain('[data-theme-overlay="theme-malformed-bk"]');
      expect(result.brandKitOverrides['--mj-brand-primary']).toBeUndefined();
      expect(result.seeds.primary).toBe(MJ_DEFAULT_SEEDS.primary);
    }
  });

  it('resolves ExternalURL logos from WebTokens and nullable-FileID asset snapshots', () => {
    const fromWebTokens = ThemeEngine.DeriveBrandKitTokenOverrides(
      makeBrandKitSnapshot({
        WebTokens: {
          LightMarkExternalURL: 'https://cdn.example.com/light-mark.png',
          DarkMarkExternalURL: 'https://cdn.example.com/dark-mark.png',
          WordmarkExternalURL: 'https://cdn.example.com/wordmark.png',
        },
        AssetSnapshot: [],
      }),
    );
    expect(fromWebTokens.logos).toEqual({
      lightMarkURL: 'https://cdn.example.com/light-mark.png',
      darkMarkURL: 'https://cdn.example.com/dark-mark.png',
      wordmarkURL: 'https://cdn.example.com/wordmark.png',
    });

    const fromExternalAsset = ThemeEngine.DeriveBrandKitTokenOverrides(
      makeBrandKitSnapshot({
        WebTokens: {},
        AssetSnapshot: [
          {
            AssetID: 'a-ext-logo',
            FileID: null,
            ExternalURL: 'https://cdn.example.com/ext-logo.png',
            Name: 'External Primary Logo',
            AssetType: 'LogoMark',
            IsPrimary: true,
          },
        ],
      }),
    );
    expect(fromExternalAsset.logos.lightMarkURL).toBe('https://cdn.example.com/ext-logo.png');
  });
});
