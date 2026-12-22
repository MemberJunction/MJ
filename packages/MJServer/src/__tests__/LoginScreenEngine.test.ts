import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DefaultLoginDesign,
  ThemeEngine,
  type BrandKitResolvedSnapshot,
} from '@memberjunction/theme-engine';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import type {
  MJApplicationEntity,
  MJBrandEntity,
  MJBrandKitEntity,
  MJPageDomainEntity,
  MJThemeEntity,
} from '@memberjunction/core-entities';

/**
 * Tests for `LoginScreenEngine` and `CreateAuthProviderCatalogRouter` (`GET /auth/login-screen`):
 *  - Default fallback behavior (only `IsDefault = true` Active themes serve as default; never drafts)
 *  - `?appSlug=` resolution against Active `MJ: Brands.Slug` and `MJ: Applications.Path`/`BrandSlug`
 *  - `Host` / `X-Forwarded-Host` resolution against `Active`/`Verified` `MJ: Page Domains`
 *  - Brand Kit token/logo resolution via `ThemeEngine.ResolveThemeWithBrandKit()`
 *  - XSS, open-redirect, SSRF, header-injection, and field-level/public-exposure safety
 *  - Express HTTP route mounting under `ApiRoute()` with `Vary` and `X-Content-Type-Options` headers
 */

const { brandKitConfigMock, authCatalogMock, mockConfig } = vi.hoisted(() => ({
  brandKitConfigMock: vi.fn(async () => undefined),
  authCatalogMock: vi.fn<() => PublicAuthProviderInfo[]>(() => []),
  mockConfig: {
    configInfo: {
      graphqlRootPath: '/',
      apiBasePath: '/',
      publicUrl: '',
      baseUrl: 'http://localhost',
      graphqlPort: 4000,
    },
  },
}));

vi.mock('../config.js', () => mockConfig);

vi.mock('@memberjunction/core-entities', () => ({
  BrandKitEngine: {
    Instance: {
      Config: brandKitConfigMock,
      Brands: [],
      BrandKits: [],
      GetKitsForBrand: () => [],
      ResolveBrandKit: async () => null,
    },
  },
}));

vi.mock('@memberjunction/core', () => ({
  BaseEngine: class {
    public LoadedConfigs: unknown[] = [];
    protected async Load(configs: unknown[]): Promise<void> {
      this.LoadedConfigs = configs;
    }
    protected GetConfigData<T>(propertyName: string): T[] {
      return (this as unknown as Record<string, T[]>)[propertyName] ?? [];
    }
    public static getInstance<T>(this: new () => T): T {
      const ctor = this as unknown as { __testSingleton?: T };
      if (!ctor.__testSingleton) {
        ctor.__testSingleton = new this();
      }
      return ctor.__testSingleton;
    }
  },
  RegisterForStartup: () => (target: unknown) => target,
  LogError: vi.fn(),
  LogStatus: vi.fn(),
  LogStatusEx: vi.fn(),
}));

vi.mock('../auth/AuthProviderEngine.js', () => ({
  AuthProviderEngine: {
    Instance: {
      GetPublicCatalog: authCatalogMock,
    },
  },
}));

vi.mock('../auth/localDevAuth.js', () => ({
  AttachLocalDevAuthRoutes: vi.fn(),
}));

import {
  EMPTY_PUBLIC_LOGIN_SCREEN,
  EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN,
  LoginScreenEngine,
  NormalizeAppSlug,
  ResolveLoginScreenHostname,
  SanitizePublicDisplayName,
  type LoginScreenBrandKitSource,
} from '../auth/LoginScreenEngine.js';
import { AUTH_CATALOG_MOUNT_PATH, CreateAuthProviderCatalogRouter } from '../auth/AuthProviderCatalogRouter.js';
import { ApiRoute } from '../apiRoot.js';

type ThemeRow = Partial<MJThemeEntity>;
type DomainRow = Partial<MJPageDomainEntity>;
type AppRow = Partial<MJApplicationEntity>;
type BrandRow = Partial<MJBrandEntity>;
type BrandKitRow = Partial<MJBrandKitEntity>;

interface EngineFixture {
  themes?: ThemeRow[];
  pageDomains?: DomainRow[];
  applications?: AppRow[];
  brands?: BrandRow[];
  brandKits?: BrandKitRow[];
  snapshotsByKitId?: Record<string, BrandKitResolvedSnapshot | null>;
  authProviders?: PublicAuthProviderInfo[];
}

function makeTheme(overrides: ThemeRow = {}): MJThemeEntity {
  return {
    ID: 'theme-default-id',
    Name: 'Default Theme',
    Seeds: '{"primary":"#0076b6"}',
    LoginScreen: null,
    LoginScreenDraft: null,
    LightMarkURL: null,
    DarkMarkURL: null,
    WordmarkURL: null,
    MonochromeURL: null,
    Overrides: null,
    CustomCSS: null,
    IsDefault: true,
    Status: 'Active',
    BrandKitID: null,
    ...overrides,
  } as MJThemeEntity;
}

function makeBrand(overrides: BrandRow = {}): MJBrandEntity {
  return {
    ID: 'brand-acme-id',
    Name: 'Acme Member Hub',
    Slug: 'acme-member-hub',
    Status: 'Active',
    EntityID: 'internal-entity-id',
    RecordID: 'internal-record-id',
    Configuration: JSON.stringify({ LegalName: 'Acme Corp Private LLC', DefaultPostalAddress: '123 Secret St' }),
    ...overrides,
  } as MJBrandEntity;
}

function makeBrandKit(overrides: BrandKitRow = {}): MJBrandKitEntity {
  return {
    ID: 'kit-acme-id',
    Name: 'Acme Brand Kit',
    BrandID: 'brand-acme-id',
    CompanyID: 'company-secret-id',
    IsDefault: true,
    Status: 'Active',
    ...overrides,
  } as MJBrandKitEntity;
}

function makeDomain(overrides: DomainRow = {}): MJPageDomainEntity {
  return {
    ID: 'domain-acme-id',
    Hostname: 'portal.acme.example',
    BrandID: 'brand-acme-id',
    Status: 'Active',
    VerificationToken: 'mj-verify-secret-token-999',
    ...overrides,
  } as MJPageDomainEntity;
}

function makeApp(overrides: AppRow = {}): MJApplicationEntity {
  return {
    ID: 'app-northstar-id',
    Name: 'NorthStar Ops',
    Path: 'northstar-ops',
    Status: 'Active',
    AgentSettings: null,
    ...overrides,
  } as MJApplicationEntity;
}

function makeBrandKitSnapshot(primaryHex: string, markUrl: string): BrandKitResolvedSnapshot {
  return {
    BrandKit: { ID: 'kit-internal-id', Name: 'Internal Kit' },
    Style: {
      Palette: [
        { Name: 'Primary', Value: primaryHex },
        { Name: 'Accent', Value: '#E86F3A' },
      ],
      Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
    },
    WebTokens: { BorderRadiusPx: 10 },
    AssetSnapshot: [
      {
        AssetID: 'asset-internal-id',
        FileID: 'file-internal-id',
        Name: 'Primary Mark',
        AssetType: 'LogoMark',
        IsPrimary: true,
        PublicURL: markUrl,
      },
    ],
  };
}

function buildEngine(fixture: EngineFixture = {}): LoginScreenEngine {
  const engine = new (LoginScreenEngine as unknown as new () => LoginScreenEngine)();
  const themes = (fixture.themes ?? []).map((r) => makeTheme(r));
  const domains = (fixture.pageDomains ?? []).map((r) => makeDomain(r));
  const apps = (fixture.applications ?? []).map((r) => makeApp(r));
  const brands = (fixture.brands ?? []).map((r) => makeBrand(r));
  const brandKits = (fixture.brandKits ?? []).map((r) => makeBrandKit(r));
  const snapshots = fixture.snapshotsByKitId ?? {};

  const brandKitSource: LoginScreenBrandKitSource = {
    Brands: brands,
    BrandKits: brandKits,
    GetKitsForBrand: (brandId) => {
      if (!brandId) return [];
      const target = brandId.trim().toLowerCase();
      return brandKits.filter((k) => k.Status === 'Active' && (k.BrandID ?? '').trim().toLowerCase() === target);
    },
    ResolveBrandKit: async (opts) => {
      const key = opts.brandKitId?.trim().toLowerCase() ?? '';
      for (const [k, v] of Object.entries(snapshots)) {
        if (k.trim().toLowerCase() === key) {
          return v;
        }
      }
      return null;
    },
  };

  const raw = engine as unknown as Record<string, unknown>;
  raw['_themes'] = themes;
  raw['_pageDomains'] = domains;
  raw['_applications'] = apps;
  raw['_brandKitSourceOverride'] = brandKitSource;
  if (fixture.authProviders) {
    raw['_authProvidersOverride'] = () => fixture.authProviders!;
  }
  return engine;
}

const SAMPLE_PROVIDERS: PublicAuthProviderInfo[] = [
  { name: 'Okta SSO', driverClass: 'okta', displayName: 'Okta', sequence: 1, isDefault: true, clientId: 'okta-pub-1' },
  { name: 'Auth0 Hub', driverClass: 'auth0', displayName: 'Auth0', sequence: 2, isDefault: false, clientId: 'auth0-pub-2' },
];

beforeEach(() => {
  vi.clearAllMocks();
  authCatalogMock.mockReturnValue(SAMPLE_PROVIDERS);
  ThemeEngine.ClearBrandKitResolver();
  mockConfig.configInfo.apiBasePath = '/';
});

afterEach(() => {
  ThemeEngine.ClearBrandKitResolver();
  mockConfig.configInfo.apiBasePath = '/';
});

describe('LoginScreenEngine input validation helpers', () => {
  it('accepts valid lowercase slugs and normalizes case/whitespace', () => {
    expect(NormalizeAppSlug('acme-member-hub')).toBe('acme-member-hub');
    expect(NormalizeAppSlug('  NorthStar_Ops-1  ')).toBe('northstar_ops-1');
    expect(NormalizeAppSlug('a')).toBe('a');
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['XSS script tag', '<script>alert(1)</script>'],
    ['URL / SSRF attempt', 'https://evil.example/brand'],
    ['path traversal', '../../etc/passwd'],
    ['SQL injection', "acme' OR '1'='1"],
    ['leading hyphen', '-acme'],
    ['trailing hyphen', 'acme-'],
    ['overlength (>120 chars)', 'a'.repeat(121)],
    ['array query param', ['acme', 'northstar']],
    ['non-string', 42],
  ])('rejects hostile or invalid appSlug: %s', (_label, input) => {
    expect(NormalizeAppSlug(input)).toBeNull();
  });

  it('validates Host and X-Forwarded-Host strictly and respects TrustForwardedHost', () => {
    expect(
      ResolveLoginScreenHostname({ 'x-forwarded-host': 'Portal.Acme.Example:443, proxy.internal', host: 'api.local:4001' }, undefined, true),
    ).toBe('portal.acme.example');

    expect(
      ResolveLoginScreenHostname({ 'x-forwarded-host': 'portal.acme.example', host: 'api.local:4001' }, undefined, false),
    ).toBe('api.local');

    // Malformed X-Forwarded-Host fails closed rather than falling through to Host
    expect(
      ResolveLoginScreenHostname({ 'x-forwarded-host': 'evil.example/redirect?to=https://attacker.example', host: 'portal.acme.example' }, undefined, true),
    ).toBeNull();

    // Repeated header arrays fail closed
    expect(
      ResolveLoginScreenHostname({ 'x-forwarded-host': ['a.example', 'b.example'], host: 'portal.acme.example' }, undefined, true),
    ).toBeNull();
    expect(ResolveLoginScreenHostname({ host: ['a.example', 'b.example'] }, undefined, false)).toBeNull();

    // CRLF / XSS / userinfo host headers fail closed
    expect(ResolveLoginScreenHostname({ host: 'evil.example\r\nX-Evil: 1' })).toBeNull();
    expect(ResolveLoginScreenHostname({ host: 'user@evil.example' })).toBeNull();
    expect(ResolveLoginScreenHostname({ host: '<script>alert(1)</script>' })).toBeNull();
  });

  it('sanitizes public display names by stripping HTML angle brackets and control characters', () => {
    expect(SanitizePublicDisplayName('  Acme Member Hub  ')).toBe('Acme Member Hub');
    expect(SanitizePublicDisplayName('<b>Acme</b>\u0000\r\nHub')).toBe('bAcme/bHub');
    expect(SanitizePublicDisplayName('<>')).toBeNull();
    expect(SanitizePublicDisplayName('x'.repeat(200))?.length).toBe(120);
  });
});

describe('LoginScreenEngine', () => {
  it('loads Active themes, serving Page Domains, Active Applications, and preloads BrandKitEngine', async () => {
    const engine = buildEngine();
    (engine as unknown as Record<string, unknown>)['_brandKitSourceOverride'] = null;
    await engine.Config();
    expect((engine as unknown as { LoadedConfigs: unknown[] }).LoadedConfigs).toEqual([
      expect.objectContaining({ EntityName: 'MJ: Themes', Filter: `Status = 'Active'`, OrderBy: 'IsDefault DESC, __mj_UpdatedAt DESC' }),
      expect.objectContaining({ EntityName: 'MJ: Page Domains', Filter: `Status IN ('Active', 'Verified')` }),
      expect.objectContaining({ EntityName: 'MJ: Applications', Filter: `Status = 'Active'` }),
    ]);
    expect(brandKitConfigMock).toHaveBeenCalledTimes(1);
  });

  it('serves the default Active theme design, logos, and seeds, and never the draft', () => {
    const design = DefaultLoginDesign();
    const draft = JSON.stringify({ ...DefaultLoginDesign(), Heading: 'Secret launch page' });
    const result = buildEngine({
      themes: [{ Name: 'Acme', LoginScreen: JSON.stringify(design), LoginScreenDraft: draft, LightMarkURL: 'https://cdn.example.org/m.svg' }],
    }).GetPublicLoginScreen();

    expect(result).toEqual({
      ThemeName: 'Acme',
      Design: design,
      Seeds: { primary: '#0076b6' },
      Logos: { lightMarkURL: 'https://cdn.example.org/m.svg' },
    });
    expect(JSON.stringify(result)).not.toContain('Secret launch page');
  });

  it('drops unsafe design, seed, and logo values from hand-edited rows', () => {
    const tampered = DefaultLoginDesign();
    tampered.Regions.PanelBottom = [{
      ID: 'b-x',
      Type: 'links',
      Links: [{ Label: 'Help', Href: 'javascript:alert(1)' }],
      Width: 'full',
      HideWhenStacked: false,
    }];
    const result = buildEngine({
      themes: [{
        Name: 'Acme',
        LoginScreen: JSON.stringify(tampered),
        Seeds: JSON.stringify({ primary: '#0076b6', fontFamily: 'x;} body{background:url(https://evil.example/t)} a{' }),
        LightMarkURL: 'javascript:alert(1)',
      }],
    }).GetPublicLoginScreen();

    expect(result.Design).toBeNull();
    expect(result.Seeds).toEqual({ primary: '#0076b6' });
    expect(result.Logos).toEqual({});
  });

  it('answers empty when there is no default theme and never leaks non-default tenant themes as system default', async () => {
    const emptyEngine = buildEngine({ themes: [] });
    expect(emptyEngine.GetPublicLoginScreen()).toEqual(EMPTY_PUBLIC_LOGIN_SCREEN);

    const tenantOnlyEngine = buildEngine({
      themes: [{ ID: 't-tenant', Name: 'Tenant Only', IsDefault: false, BrandKitID: 'kit-acme-id' }],
      brands: [{ ID: 'brand-acme-id', Name: 'Acme Member Hub', Slug: 'acme-member-hub' }],
      brandKits: [{ ID: 'kit-acme-id', BrandID: 'brand-acme-id' }],
    });
    expect(tenantOnlyEngine.GetPublicLoginScreen()).toEqual(EMPTY_PUBLIC_LOGIN_SCREEN);
    const resolved = await tenantOnlyEngine.ResolvePublicLoginScreen({ AppSlug: 'unknown-slug', Host: 'unknown.example' });
    expect(resolved).toEqual({
      ...EMPTY_PUBLIC_LOGIN_SCREEN,
      DisplayName: null,
      AuthProviders: SAMPLE_PROVIDERS,
      ExplorerUrl: null,
    });
  });

  it('resolves ?appSlug= matching an Active Brand, merging Brand Kit seeds and logos with theme design', async () => {
    const design = DefaultLoginDesign();
    const engine = buildEngine({
      themes: [
        { ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' },
        {
          ID: 't-acme',
          Name: 'Acme Theme',
          IsDefault: false,
          BrandKitID: 'KIT-ACME-ID', // uppercase UUID proves case-insensitive UUID matching
          Seeds: '{"primary":"#0076b6"}',
          LoginScreen: JSON.stringify(design),
          LoginScreenDraft: JSON.stringify({ ...design, Heading: 'Confidential Draft' }),
        },
      ],
      brands: [{ ID: 'brand-acme-id', Name: 'Acme Member Hub', Slug: 'acme-member-hub' }],
      brandKits: [{ ID: 'kit-acme-id', Name: 'Acme Kit', BrandID: 'brand-acme-id' }],
      snapshotsByKitId: {
        'kit-acme-id': makeBrandKitSnapshot('#0F2A44', 'https://cdn.acme.example/mark.svg'),
      },
    });

    const result = await engine.ResolvePublicLoginScreen({ AppSlug: 'Acme-Member-Hub' });

    expect(result.ThemeName).toBe('Acme Theme');
    expect(result.DisplayName).toBe('Acme Member Hub');
    expect(result.Design).toEqual(design);
    expect(result.Seeds?.primary).toBe('#0f2a44');
    expect(result.Seeds?.accent).toBe('#e86f3a');
    expect(result.Logos).toEqual({ lightMarkURL: 'https://cdn.acme.example/mark.svg' });
    expect(result.AuthProviders).toEqual(SAMPLE_PROVIDERS);

    // Public exposure / FLS invariant: zero internal IDs, drafts, tokens, or private brand metadata
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('Confidential Draft');
    expect(serialized).not.toContain('brand-acme-id');
    expect(serialized).not.toContain('kit-acme-id');
    expect(serialized).not.toContain('t-acme');
    expect(serialized).not.toContain('company-secret-id');
    expect(serialized).not.toContain('internal-entity-id');
    expect(serialized).not.toContain('Acme Corp Private LLC');
    expect(serialized).not.toContain('123 Secret St');
  });

  it('derives pre-auth seeds and logos directly from a Brand Kit when the Brand has no custom MJ: Themes row', async () => {
    const engine = buildEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [{ ID: 'brand-contoso', Name: 'Contoso Assist', Slug: 'contoso-assist' }],
      brandKits: [{ ID: 'kit-contoso', Name: 'Contoso Kit', BrandID: 'brand-contoso' }],
      snapshotsByKitId: {
        'kit-contoso': makeBrandKitSnapshot('#1B4332', 'https://cdn.contoso.example/logo.svg'),
      },
    });

    const result = await engine.ResolvePublicLoginScreen({ AppSlug: 'contoso-assist' });

    expect(result.DisplayName).toBe('Contoso Assist');
    expect(result.ThemeName).toBe('Contoso Kit');
    expect(result.Design).toBeNull();
    expect(result.Seeds?.primary).toBe('#1b4332');
    expect(result.Logos).toEqual({ lightMarkURL: 'https://cdn.contoso.example/logo.svg' });
  });

  it('resolves ?appSlug= matching an Active Application Path or BrowserExtension.BrandSlug and prioritizes DefaultAuthProvider', async () => {
    const engine = buildEngine({
      themes: [
        { ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' },
        { ID: 't-ops', Name: 'NorthStar Theme', IsDefault: false, BrandKitID: 'kit-ops', Seeds: '{"primary":"#111111"}' },
      ],
      applications: [
        {
          ID: 'app-ops',
          Name: 'NorthStar Ops',
          Path: 'northstar-ops',
          Status: 'Active',
          AgentSettings: JSON.stringify({
            BrowserExtension: {
              BrandSlug: 'northstar-ext',
              BrandKitID: 'kit-ops',
              DefaultAuthProvider: 'auth0',
            },
          }),
        },
      ],
      snapshotsByKitId: {
        'kit-ops': makeBrandKitSnapshot('#3B0764', 'https://cdn.northstar.example/mark.svg'),
      },
    });

    const byPath = await engine.ResolvePublicLoginScreen({ AppSlug: 'northstar-ops' });
    expect(byPath.DisplayName).toBe('NorthStar Ops');
    expect(byPath.ThemeName).toBe('NorthStar Theme');
    expect(byPath.Seeds?.primary).toBe('#3b0764');
    expect(byPath.AuthProviders.find((p) => p.driverClass === 'auth0')?.isDefault).toBe(true);
    expect(byPath.AuthProviders.find((p) => p.driverClass === 'okta')?.isDefault).toBe(false);

    const byExtSlug = await engine.ResolvePublicLoginScreen({ AppSlug: 'northstar-ext' });
    expect(byExtSlug.DisplayName).toBe('NorthStar Ops');
    expect(byExtSlug.Seeds?.primary).toBe('#3b0764');
  });

  it('resolves Host scoping against Active/Verified MJ: Page Domains and ignores Pending/Disabled domains', async () => {
    const engine = buildEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [
        { ID: 'brand-acme', Name: 'Acme Member Hub', Slug: 'acme-member-hub', Status: 'Active' },
        { ID: 'brand-pending', Name: 'Pending Org', Slug: 'pending-org', Status: 'Active' },
        { ID: 'brand-inactive', Name: 'Retired Brand', Slug: 'retired-brand', Status: 'Inactive' },
      ],
      brandKits: [
        { ID: 'kit-acme', Name: 'Acme Kit', BrandID: 'brand-acme' },
        { ID: 'kit-pending', Name: 'Pending Kit', BrandID: 'brand-pending' },
      ],
      pageDomains: [
        { ID: 'd-acme', Hostname: 'portal.acme.example', BrandID: 'brand-acme', Status: 'Verified', VerificationToken: 'secret-tok-1' },
        { ID: 'd-pending', Hostname: 'pending.example', BrandID: 'brand-pending', Status: 'Pending', VerificationToken: 'secret-tok-2' },
        { ID: 'd-disabled', Hostname: 'disabled.example', BrandID: 'brand-acme', Status: 'Disabled', VerificationToken: 'secret-tok-3' },
        { ID: 'd-inactive-brand', Hostname: 'retired.example', BrandID: 'brand-inactive', Status: 'Active', VerificationToken: 'secret-tok-4' },
      ],
      snapshotsByKitId: {
        'kit-acme': makeBrandKitSnapshot('#0F2A44', 'https://cdn.acme.example/mark.svg'),
        'kit-pending': makeBrandKitSnapshot('#991B1B', 'https://cdn.pending.example/mark.svg'),
      },
    });

    const matched = await engine.ResolvePublicLoginScreen({ Host: 'PORTAL.ACME.EXAMPLE:443' });
    expect(matched.DisplayName).toBe('Acme Member Hub');
    expect(matched.Seeds?.primary).toBe('#0f2a44');
    expect(JSON.stringify(matched)).not.toContain('secret-tok-1');

    // Pending, Disabled, and Inactive-brand hosts all fall back to system default
    for (const host of ['pending.example', 'disabled.example', 'retired.example']) {
      const fallback = await engine.ResolvePublicLoginScreen({ Host: host });
      expect(fallback.ThemeName).toBe('System Default');
      expect(fallback.DisplayName).toBe('System Default');
      expect(fallback.Seeds?.primary).toBe('#0076b6');
    }
  });

  it('gives explicit ?appSlug= precedence over Host and falls back to Host when ?appSlug= does not match', async () => {
    const engine = buildEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [
        { ID: 'brand-acme', Name: 'Acme Member Hub', Slug: 'acme-member-hub' },
        { ID: 'brand-northstar', Name: 'NorthStar Ops', Slug: 'northstar-ops' },
      ],
      brandKits: [
        { ID: 'kit-acme', Name: 'Acme Kit', BrandID: 'brand-acme' },
        { ID: 'kit-northstar', Name: 'NorthStar Kit', BrandID: 'brand-northstar' },
      ],
      pageDomains: [{ ID: 'd-acme', Hostname: 'portal.acme.example', BrandID: 'brand-acme', Status: 'Active' }],
      snapshotsByKitId: {
        'kit-acme': makeBrandKitSnapshot('#0F2A44', 'https://cdn.acme.example/mark.svg'),
        'kit-northstar': makeBrandKitSnapshot('#7C3AED', 'https://cdn.northstar.example/mark.svg'),
      },
    });

    const slugWins = await engine.ResolvePublicLoginScreen({ AppSlug: 'northstar-ops', Host: 'portal.acme.example' });
    expect(slugWins.DisplayName).toBe('NorthStar Ops');
    expect(slugWins.Seeds?.primary).toBe('#7c3aed');

    const hostFallback = await engine.ResolvePublicLoginScreen({ AppSlug: 'unknown-slug', Host: 'portal.acme.example' });
    expect(hostFallback.DisplayName).toBe('Acme Member Hub');
    expect(hostFallback.Seeds?.primary).toBe('#0f2a44');
  });

  it('strips unsafe Brand Kit logo URLs (http, javascript, data, path traversal) before returning public response', async () => {
    const engine = buildEngine({
      brands: [{ ID: 'brand-unsafe', Name: '<script>Acme</script>', Slug: 'unsafe-brand' }],
      brandKits: [{ ID: 'kit-unsafe', Name: 'Unsafe Kit', BrandID: 'brand-unsafe' }],
      snapshotsByKitId: {
        'kit-unsafe': {
          Style: {
            Palette: [{ Name: 'Primary', Value: '#1D4ED8' }],
          },
          AssetSnapshot: [
            {
              AssetID: 'a1',
              FileID: 'f1',
              Name: 'JS Logo',
              AssetType: 'LogoMark',
              IsPrimary: true,
              PublicURL: 'javascript:alert(1)',
            },
            {
              AssetID: 'a2',
              FileID: 'f2',
              Name: 'HTTP Logo',
              AssetType: 'Logo',
              IsPrimary: false,
              PublicURL: 'http://insecure.example/logo.png',
            },
          ],
        },
      },
    });

    const result = await engine.ResolvePublicLoginScreen({ AppSlug: 'unsafe-brand' });
    expect(result.Logos).toEqual({});
    expect(result.DisplayName).toBe('scriptAcme/script');
    expect(result.DisplayName).not.toContain('<');
    expect(result.DisplayName).not.toContain('>');
  });

  it('ignores Inactive Brand Kits on Application.BrandKitID / Theme.BrandKitID and preserves defaultTheme BrandKit on fallback', async () => {
    const defaultDesign = DefaultLoginDesign();
    const engine = buildEngine({
      themes: [{
        ID: 't-default',
        Name: 'System Default',
        IsDefault: true,
        BrandKitID: 'kit-default-active',
        Seeds: '{"primary":"#0076b6"}',
        LoginScreen: JSON.stringify(defaultDesign),
      }],
      brandKits: [
        { ID: 'kit-default-active', Name: 'Default Active Kit', BrandID: null, Status: 'Active' },
        { ID: 'kit-retired', Name: 'Retired Kit', BrandID: null, Status: 'Inactive' },
      ],
      applications: [{
        ID: 'app-ops',
        Name: 'NorthStar Ops',
        Path: 'northstar-ops',
        Status: 'Active',
        AgentSettings: JSON.stringify({ BrowserExtension: { BrandKitID: 'kit-retired' } }),
      }],
      snapshotsByKitId: {
        'kit-default-active': {
          BrandKit: { ID: 'kit-default-active', Name: 'Default Active Kit', Status: 'Active' } as BrandKitResolvedSnapshot['BrandKit'],
          Style: { Palette: [{ Name: 'Primary', Value: '#047857' }] },
        },
        'kit-retired': {
          BrandKit: { ID: 'kit-retired', Name: 'Retired Kit', Status: 'Inactive' } as BrandKitResolvedSnapshot['BrandKit'],
          Style: { Palette: [{ Name: 'Primary', Value: '#991B1B' }] },
        },
      },
    });

    const result = await engine.ResolvePublicLoginScreen({ AppSlug: 'northstar-ops' });
    expect(result.DisplayName).toBe('NorthStar Ops');
    expect(result.Seeds?.primary).toBe('#047857');
    expect(result.Design).toEqual(defaultDesign);
  });

  it('ignores Brand Kits belonging to Inactive/Archived Brands and falls back cleanly on Theme.BrandKitID and resolver failures', async () => {
    const defaultDesign = DefaultLoginDesign();

    // 1. defaultTheme.BrandKitID pointing to an Inactive Brand Kit falls back to the theme's own seeds/logos
    const inactiveDefaultKitEngine = buildEngine({
      themes: [{
        ID: 't-default',
        Name: 'System Default',
        IsDefault: true,
        BrandKitID: 'kit-retired',
        Seeds: '{"primary":"#0076b6"}',
        LightMarkURL: 'https://cdn.default.example/mark.svg',
      }],
      brandKits: [{ ID: 'kit-retired', Name: 'Retired Kit', BrandID: null, Status: 'Inactive' }],
      snapshotsByKitId: {
        'kit-retired': {
          BrandKit: { ID: 'kit-retired', Name: 'Retired Kit', Status: 'Inactive' } as BrandKitResolvedSnapshot['BrandKit'],
          Style: { Palette: [{ Name: 'Primary', Value: '#991B1B' }] },
        },
      },
    });
    const inactiveDefaultRes = await inactiveDefaultKitEngine.ResolvePublicLoginScreen();
    expect(inactiveDefaultRes.Seeds?.primary).toBe('#0076b6');
    expect(inactiveDefaultRes.Logos).toEqual({ lightMarkURL: 'https://cdn.default.example/mark.svg' });

    // 2. Application pointing to an Active kit under an Archived Brand falls back to defaultTheme + its active BrandKit
    const archivedBrandKitEngine = buildEngine({
      themes: [{
        ID: 't-default',
        Name: 'System Default',
        IsDefault: true,
        BrandKitID: 'kit-default-active',
        Seeds: '{"primary":"#0076b6"}',
        LoginScreen: JSON.stringify(defaultDesign),
      }],
      brands: [{ ID: 'brand-archived', Name: 'Archived Org', Slug: 'archived-org', Status: 'Archived' }],
      brandKits: [
        { ID: 'kit-default-active', Name: 'Default Active Kit', BrandID: null, Status: 'Active' },
        { ID: 'kit-under-archived', Name: 'Orphaned Kit', BrandID: 'brand-archived', Status: 'Active' },
      ],
      applications: [{
        ID: 'app-ops',
        Name: 'NorthStar Ops',
        Path: 'northstar-ops',
        Status: 'Active',
        AgentSettings: JSON.stringify({ BrowserExtension: { BrandKitID: 'kit-under-archived' } }),
      }],
      snapshotsByKitId: {
        'kit-default-active': makeBrandKitSnapshot('#047857', 'https://cdn.default.example/mark.svg'),
        'kit-under-archived': makeBrandKitSnapshot('#991B1B', 'https://cdn.archived.example/mark.svg'),
      },
    });
    const archivedRes = await archivedBrandKitEngine.ResolvePublicLoginScreen({ AppSlug: 'northstar-ops' });
    expect(archivedRes.DisplayName).toBe('NorthStar Ops');
    expect(archivedRes.Seeds?.primary).toBe('#047857');
    expect(archivedRes.Design).toEqual(defaultDesign);

    // 3. When an application BrandKitID is missing or the resolver throws, fallback still honors defaultTheme.BrandKitID
    const missingKitEngine = buildEngine({
      themes: [{
        ID: 't-default',
        Name: 'System Default',
        IsDefault: true,
        BrandKitID: 'kit-default-active',
        Seeds: '{"primary":"#0076b6"}',
        LoginScreen: JSON.stringify(defaultDesign),
      }],
      applications: [{
        ID: 'app-missing',
        Name: 'Missing Kit App',
        Path: 'missing-kit-app',
        Status: 'Active',
        AgentSettings: JSON.stringify({ BrowserExtension: { BrandKitID: 'kit-does-not-exist' } }),
      }],
      snapshotsByKitId: {
        'kit-default-active': makeBrandKitSnapshot('#047857', 'https://cdn.default.example/mark.svg'),
      },
    });
    const missingRes = await missingKitEngine.ResolvePublicLoginScreen({ AppSlug: 'missing-kit-app' });
    expect(missingRes.DisplayName).toBe('Missing Kit App');
    expect(missingRes.Seeds?.primary).toBe('#047857');
    expect(missingRes.Design).toEqual(defaultDesign);
  });
});

describe('CreateAuthProviderCatalogRouter GET /auth/login-screen HTTP endpoint', () => {
  async function startTestServer(options?: {
    TrustForwardedHost?: boolean;
    BasePath?: string;
    TrustProxy?: boolean | number;
  }): Promise<{
    baseUrl: string;
    close: () => Promise<void>;
  }> {
    mockConfig.configInfo.apiBasePath = options?.BasePath ?? '/';
    const app = express();
    if (options?.TrustProxy !== undefined) {
      app.set('trust proxy', options.TrustProxy);
    }
    app.use(ApiRoute(AUTH_CATALOG_MOUNT_PATH), CreateAuthProviderCatalogRouter({ TrustForwardedHost: options?.TrustForwardedHost }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      close: async () => {
        mockConfig.configInfo.apiBasePath = '/';
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      },
    };
  }

  function installSingletonEngine(fixture: EngineFixture): void {
    const engine = buildEngine(fixture);
    (LoginScreenEngine as unknown as { __testSingleton: LoginScreenEngine }).__testSingleton = engine;
  }

  it('serves scoped branding by ?appSlug= and X-Forwarded-Host under ApiRoute(), sets Vary and nosniff, and never reflects hostile input', async () => {
    installSingletonEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [
        { ID: 'brand-acme', Name: 'Acme Member Hub', Slug: 'acme-member-hub' },
        { ID: 'brand-host', Name: 'Contoso Portal', Slug: 'contoso-portal' },
      ],
      brandKits: [
        { ID: 'kit-acme', Name: 'Acme Kit', BrandID: 'brand-acme' },
        { ID: 'kit-host', Name: 'Contoso Kit', BrandID: 'brand-host' },
      ],
      pageDomains: [{ ID: 'd-contoso', Hostname: 'login.contoso.example', BrandID: 'brand-host', Status: 'Active' }],
      snapshotsByKitId: {
        'kit-acme': makeBrandKitSnapshot('#0F2A44', 'https://cdn.acme.example/mark.svg'),
        'kit-host': makeBrandKitSnapshot('#047857', 'https://cdn.contoso.example/mark.svg'),
      },
    });

    const srv = await startTestServer({ BasePath: '/api', TrustForwardedHost: true });
    try {
      // 1. ?appSlug= match under MJAPI_BASE_PATH=/api
      const slugRes = await fetch(`${srv.baseUrl}/api/auth/login-screen?appSlug=acme-member-hub`);
      expect(slugRes.status).toBe(200);
      expect(slugRes.headers.get('vary')).toBe('Host, X-Forwarded-Host');
      expect(slugRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(slugRes.headers.get('cache-control')).toContain('max-age=');
      const slugBody = (await slugRes.json()) as Record<string, unknown>;
      expect(slugBody['DisplayName']).toBe('Acme Member Hub');
      expect((slugBody['Seeds'] as Record<string, unknown>)['primary']).toBe('#0f2a44');
      expect(slugBody['AuthProviders']).toEqual(SAMPLE_PROVIDERS);

      // 2. X-Forwarded-Host match
      const hostRes = await fetch(`${srv.baseUrl}/api/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example:443' },
      });
      expect(hostRes.status).toBe(200);
      const hostBody = (await hostRes.json()) as Record<string, unknown>;
      expect(hostBody['DisplayName']).toBe('Contoso Portal');
      expect((hostBody['Seeds'] as Record<string, unknown>)['primary']).toBe('#047857');

      // 3. Hostile XSS / open-redirect query param never reflected, falls back cleanly to default
      const hostilePayload = '<script>alert(1)</script>';
      const hostileRes = await fetch(`${srv.baseUrl}/api/auth/login-screen?appSlug=${encodeURIComponent(hostilePayload)}`);
      expect(hostileRes.status).toBe(200);
      const hostileText = await hostileRes.text();
      expect(hostileText).not.toContain('alert(1)');
      expect(hostileText).not.toContain('<script>');
      const hostileBody = JSON.parse(hostileText) as Record<string, unknown>;
      expect(hostileBody['ThemeName']).toBe('System Default');
    } finally {
      await srv.close();
    }
  });

  it('ignores spoofed X-Forwarded-Host by default unless TrustForwardedHost or trust proxy is explicitly enabled', async () => {
    expect(
      ResolveLoginScreenHostname({ 'x-forwarded-host': 'login.contoso.example', host: 'portal.acme.example' }),
    ).toBe('portal.acme.example');

    installSingletonEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [{ ID: 'brand-host', Name: 'Contoso Portal', Slug: 'contoso-portal' }],
      brandKits: [{ ID: 'kit-host', Name: 'Contoso Kit', BrandID: 'brand-host' }],
      pageDomains: [{ ID: 'd-contoso', Hostname: 'login.contoso.example', BrandID: 'brand-host', Status: 'Active' }],
      snapshotsByKitId: { 'kit-host': makeBrandKitSnapshot('#047857', 'https://cdn.contoso.example/mark.svg') },
    });

    const srv = await startTestServer(); // default MountAuthCatalogRoute options
    try {
      const res = await fetch(`${srv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(res.headers.get('vary')).toBe('Host');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['DisplayName']).toBe('System Default');
    } finally {
      await srv.close();
    }
  });

  it('honors X-Forwarded-Host when Express trust proxy or env opt-in is enabled, and respects explicit false override', async () => {
    installSingletonEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [{ ID: 'brand-host', Name: 'Contoso Portal', Slug: 'contoso-portal' }],
      brandKits: [{ ID: 'kit-host', Name: 'Contoso Kit', BrandID: 'brand-host' }],
      pageDomains: [{ ID: 'd-contoso', Hostname: 'login.contoso.example', BrandID: 'brand-host', Status: 'Active' }],
      snapshotsByKitId: { 'kit-host': makeBrandKitSnapshot('#047857', 'https://cdn.contoso.example/mark.svg') },
    });

    // 1. Express trust proxy opts in
    const trustProxySrv = await startTestServer({ TrustProxy: 1 });
    try {
      const res = await fetch(`${trustProxySrv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(res.headers.get('vary')).toBe('Host, X-Forwarded-Host');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['DisplayName']).toBe('Contoso Portal');
    } finally {
      await trustProxySrv.close();
    }

    // 2. Explicit TrustForwardedHost: false overrides Express trust proxy
    const overrideFalseSrv = await startTestServer({ TrustProxy: 1, TrustForwardedHost: false });
    try {
      const res = await fetch(`${overrideFalseSrv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(res.headers.get('vary')).toBe('Host');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['DisplayName']).toBe('System Default');
    } finally {
      await overrideFalseSrv.close();
    }

    // 3. Env opt-in (MJ_PAGES_TRUST_FORWARDED_HOST=true) and explicit MJ_AUTH_TRUST_FORWARDED_HOST=false override
    const prevAuth = process.env['MJ_AUTH_TRUST_FORWARDED_HOST'];
    const prevPages = process.env['MJ_PAGES_TRUST_FORWARDED_HOST'];
    const envSrv = await startTestServer({ TrustProxy: 1 });
    try {
      delete process.env['MJ_AUTH_TRUST_FORWARDED_HOST'];
      process.env['MJ_PAGES_TRUST_FORWARDED_HOST'] = 'true';
      const optInRes = await fetch(`${envSrv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(optInRes.headers.get('vary')).toBe('Host, X-Forwarded-Host');
      expect(((await optInRes.json()) as Record<string, unknown>)['DisplayName']).toBe('Contoso Portal');

      process.env['MJ_AUTH_TRUST_FORWARDED_HOST'] = 'false';
      const optOutRes = await fetch(`${envSrv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(optOutRes.headers.get('vary')).toBe('Host');
      expect(((await optOutRes.json()) as Record<string, unknown>)['DisplayName']).toBe('System Default');
    } finally {
      if (prevAuth === undefined) delete process.env['MJ_AUTH_TRUST_FORWARDED_HOST'];
      else process.env['MJ_AUTH_TRUST_FORWARDED_HOST'] = prevAuth;
      if (prevPages === undefined) delete process.env['MJ_PAGES_TRUST_FORWARDED_HOST'];
      else process.env['MJ_PAGES_TRUST_FORWARDED_HOST'] = prevPages;
      await envSrv.close();
    }
  });

  it('ignores X-Forwarded-Host and sets Vary: Host when TrustForwardedHost is false', async () => {
    installSingletonEngine({
      themes: [{ ID: 't-default', Name: 'System Default', IsDefault: true, Seeds: '{"primary":"#0076b6"}' }],
      brands: [{ ID: 'brand-host', Name: 'Contoso Portal', Slug: 'contoso-portal' }],
      brandKits: [{ ID: 'kit-host', Name: 'Contoso Kit', BrandID: 'brand-host' }],
      pageDomains: [{ ID: 'd-contoso', Hostname: 'login.contoso.example', BrandID: 'brand-host', Status: 'Active' }],
      snapshotsByKitId: {
        'kit-host': makeBrandKitSnapshot('#047857', 'https://cdn.contoso.example/mark.svg'),
      },
    });

    const srv = await startTestServer({ TrustForwardedHost: false });
    try {
      const res = await fetch(`${srv.baseUrl}/auth/login-screen`, {
        headers: { 'X-Forwarded-Host': 'login.contoso.example' },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('vary')).toBe('Host');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['ThemeName']).toBe('System Default');
    } finally {
      await srv.close();
    }
  });

  it('returns EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN with HTTP 200 if ResolvePublicLoginScreen throws', async () => {
    const brokenEngine = buildEngine();
    vi.spyOn(brokenEngine, 'ResolvePublicLoginScreen').mockRejectedValue(new Error('cache failure'));
    (LoginScreenEngine as unknown as { __testSingleton: LoginScreenEngine }).__testSingleton = brokenEngine;

    const srv = await startTestServer();
    try {
      const res = await fetch(`${srv.baseUrl}/auth/login-screen`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN);
    } finally {
      await srv.close();
    }
  });
});
