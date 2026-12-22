/**
 * @fileoverview Caches active themes, custom domains, and applications for the public
 * `GET /auth/login-screen` route, resolving multi-tenant and white-label pre-auth branding
 * by validated `?appSlug=` query parameter or `Host`/`X-Forwarded-Host` header.
 *
 * @module @memberjunction/server/auth
 */
import {
  BaseEngine,
  BaseEnginePropertyConfig,
  LogError,
  RegisterForStartup,
  UserInfo,
  type IMetadataProvider,
  type PublicAuthProviderInfo,
} from '@memberjunction/core';
import {
  BrandKitEngine,
  type MJApplicationEntity,
  type MJApplicationEntity_IAgentSettings,
  type MJBrandEntity,
  type MJBrandKitEntity,
  type MJPageDomainEntity,
  type MJThemeEntity,
} from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { NormalizePageHostname } from '@memberjunction/public-pages-core';
import {
  MJ_DEFAULT_SEEDS,
  ParseLoginDesign,
  PublicLoginScreenFromTheme,
  SanitizePublicLoginScreen,
  ThemeEngine,
  type BrandKitResolvedSnapshot,
  type BrandKitResolver,
  type PublicLoginScreen,
  type ThemeBrandKitInput,
} from '@memberjunction/theme-engine';
import { AuthProviderEngine } from './AuthProviderEngine.js';

/** Matches `MJ: Brands.Slug` (`nvarchar(120)`) and bounds `?appSlug=` input length. */
const MAX_APP_SLUG_LENGTH = 120; // Matches MJ: Brands.Slug nvarchar(120) column width

/** Bounds public display names to prevent oversized pre-auth payloads. */
const MAX_DISPLAY_NAME_LENGTH = 120; // Bounds public display name length for pre-auth UI chrome

/** Standard safe URL length ceiling matching MAX_POLICY_URL_LENGTH for pre-auth discovery payloads. */
const MAX_PUBLIC_EXPLORER_URL_LENGTH = 2048; // Standard safe URL length ceiling for pre-auth Explorer URL discovery

/** Strict allowlist for `?appSlug=` values: lowercase alphanumeric with internal hyphens/underscores. */
const APP_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,118}[a-z0-9])?$/;

/** Strips ASCII control characters and HTML angle brackets from public display names. */
const UNSAFE_DISPLAY_NAME_CHARS = /[\u0000-\u001f\u007f<>]/g;

/** Loopback hostnames permitted to use plain `http://` for local development. */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** What the legacy projection returns when there is no default theme, or it cannot be read. */
export const EMPTY_PUBLIC_LOGIN_SCREEN: Readonly<PublicLoginScreen> = {
  ThemeName: null,
  Design: null,
  Seeds: null,
  Logos: {},
};

/**
 * Validated lookup hints extracted from an unauthenticated `GET /auth/login-screen` request.
 * Values are used exclusively for in-memory matching against configured records and are never
 * reflected into responses or outbound network calls.
 */
export interface LoginScreenScope {
  /** Validated application or brand slug from `?appSlug=<slug>`. */
  AppSlug?: string | null;
  /** Validated lowercase DNS hostname from `Host` / `X-Forwarded-Host`. */
  Host?: string | null;
}

/**
 * Public unauthenticated pre-auth branding payload served by `GET /auth/login-screen`.
 * Contains strictly world-readable branding fields and public auth provider metadata —
 * never internal record IDs, drafts, credentials, or tenant PII.
 */
export interface ScopedPublicLoginScreen extends PublicLoginScreen {
  /** Public display name for the matched brand, application, or theme (never an untrusted echo). */
  DisplayName: string | null;
  /** Active, client-visible auth providers for the pre-auth login picker. */
  AuthProviders: PublicAuthProviderInfo[];
  /** Normalized public MJ Explorer base URL from `MJ_EXPLORER_URL`, or `null` when unset/invalid. */
  ExplorerUrl: string | null;
}

/** What `GET /auth/login-screen` serves when no theme matches or on error/rate-limit. */
export const EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN: Readonly<ScopedPublicLoginScreen> = {
  ...EMPTY_PUBLIC_LOGIN_SCREEN,
  DisplayName: null,
  AuthProviders: [],
  ExplorerUrl: null,
};

/**
 * Structural subset of `BrandKitEngine` consumed by `LoginScreenEngine`. Allows tests to supply
 * deterministic in-memory fixtures without standing up a database provider.
 */
export interface LoginScreenBrandKitSource {
  readonly Brands: readonly MJBrandEntity[];
  readonly BrandKits?: readonly MJBrandKitEntity[];
  GetKitsForBrand(brandId: string | null | undefined): MJBrandKitEntity[];
  ResolveBrandKit: BrandKitResolver['ResolveBrandKit'];
}

interface SnapshotStatusMetadata {
  readonly Status?: string | null;
  readonly BrandID?: string | null;
}

interface BrandKitSnapshotWithStatus extends BrandKitResolvedSnapshot {
  readonly BrandKit?: BrandKitResolvedSnapshot['BrandKit'] & SnapshotStatusMetadata;
  readonly Brand?: SnapshotStatusMetadata | null;
}

/** Internal resolution result connecting a matched scope to its theme, Brand Kit, and display metadata. */
interface ResolvedScopeTarget {
  Theme: MJThemeEntity | null;
  BrandKitId: string | null;
  DisplayName: string | null;
  ThemeNameFallback: string | null;
  PreferredAuthProvider: string | null;
}

/**
 * Validates and normalizes an `?appSlug=` query value.
 * Rejects repeated query arrays, non-strings, URLs, path traversal, script/HTML payloads,
 * and overly long values by returning `null`.
 */
export function NormalizeAppSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > MAX_APP_SLUG_LENGTH) {
    return null;
  }
  return APP_SLUG_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Extracts and strictly validates the request hostname from `X-Forwarded-Host` (when trusted)
 * or `Host` using RFC 1035 DNS validation (`NormalizePageHostname`).
 *
 * Repeated headers (`string[]`) and malformed forwarded headers fail closed (`null`) rather
 * than silently falling through or reflecting untrusted header data.
 */
export function ResolveLoginScreenHostname(
  headers: Record<string, string | string[] | undefined>,
  fallbackHostname?: string,
  trustForwardedHost: boolean = false,
): string | null {
  if (trustForwardedHost) {
    const forwarded = readHeaderValue(headers, 'x-forwarded-host');
    if (forwarded.Present) {
      return forwarded.Value !== null ? NormalizePageHostname(forwarded.Value) : null;
    }
  }
  const host = readHeaderValue(headers, 'host');
  if (host.Present) {
    return host.Value !== null ? NormalizePageHostname(host.Value) : null;
  }
  return NormalizePageHostname(fallbackHostname);
}

/**
 * Sanitizes a display name sourced from metadata (`MJ: Brands.Name`, `MJ: Applications.Name`,
 * `MJ: Themes.Name`) for safe inclusion in the unauthenticated login-screen payload.
 */
export function SanitizePublicDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.replace(UNSAFE_DISPLAY_NAME_CHARS, '').trim().slice(0, MAX_DISPLAY_NAME_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Validates and normalizes a public MJ Explorer URL (typically from `MJ_EXPLORER_URL`) for
 * unauthenticated pre-auth discovery payloads (`GET /auth/login-screen`, `GET /client-version-policy`).
 *
 * Accepts only `https://` or loopback `http://` (`localhost`, `127.0.0.1`, `[::1]`). Rejects
 * empty/whitespace values, wildcards, control characters, backslashes, embedded credentials,
 * non-http(s) schemes, non-loopback `http://`, and URLs exceeding {@link MAX_PUBLIC_EXPLORER_URL_LENGTH}.
 * Preserves the normalized origin and optional base path without trailing slashes, dropping query
 * strings and hash fragments.
 */
export function NormalizePublicExplorerUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_PUBLIC_EXPLORER_URL_LENGTH ||
    trimmed.includes('*') ||
    trimmed.includes('\\') ||
    hasControlChar(trimmed)
  ) {
    return null;
  }
  if (hasAuthorityUserinfo(trimmed)) {
    return null;
  }
  return parseAndFormatExplorerUrl(trimmed);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasAuthorityUserinfo(rawUrl: string): boolean {
  const schemeEnd = rawUrl.indexOf('://');
  if (schemeEnd === -1) {
    return true;
  }
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  return authority.includes('@');
}

function parseAndFormatExplorerUrl(trimmed: string): string | null {
  try {
    const parsed = new URL(trimmed);
    if (parsed.username.length > 0 || parsed.password.length > 0 || parsed.origin === 'null') {
      return null;
    }
    const protocol = parsed.protocol.toLowerCase();
    const isAllowed =
      protocol === 'https:' ||
      (protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase()));
    if (!isAllowed) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${cleanPath}`;
    return normalized.length <= MAX_PUBLIC_EXPLORER_URL_LENGTH ? normalized : null;
  } catch {
    return null;
  }
}

function readHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  targetName: string,
): { Present: boolean; Value: string | null } {
  const lowerTarget = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerTarget || value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      return { Present: true, Value: null };
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? { Present: true, Value: trimmed } : { Present: false, Value: null };
  }
  return { Present: false, Value: null };
}

/**
 * Caches active themes, serving page domains, and active applications so `GET /auth/login-screen`
 * answers every anonymous page load from memory with optional `?appSlug=` / host scoping and
 * Brand Kit token resolution. Saving any of these entities refreshes the cache automatically
 * without a server restart. Severity `warn`: a failed load must not stop the server; the route
 * then serves the stock page.
 */
@RegisterForStartup({
  priority: 20,
  severity: 'warn',
  deferred: false,
  description: 'Caches active themes, domains, and apps that GET /auth/login-screen serves before sign-in',
})
export class LoginScreenEngine extends BaseEngine<LoginScreenEngine> {
  private _themes: MJThemeEntity[] = [];
  private _pageDomains: MJPageDomainEntity[] = [];
  private _applications: MJApplicationEntity[] = [];
  private _brandKitSourceOverride: LoginScreenBrandKitSource | null = null;
  private _authProvidersOverride: (() => PublicAuthProviderInfo[]) | null = null;

  public static get Instance(): LoginScreenEngine {
    return super.getInstance<LoginScreenEngine>();
  }

  public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
    const configs: Partial<BaseEnginePropertyConfig>[] = [
      {
        PropertyName: '_themes',
        EntityName: 'MJ: Themes',
        // Default themes sort first, most recently changed winning ties (as in Login Studio);
        // non-default Active themes are included so brand/app/host scoping can match them.
        Filter: `Status = 'Active'`,
        OrderBy: 'IsDefault DESC, __mj_UpdatedAt DESC',
        CacheLocal: true,
      },
      {
        PropertyName: '_pageDomains',
        EntityName: 'MJ: Page Domains',
        Filter: `Status IN ('Active', 'Verified')`,
        CacheLocal: true,
      },
      {
        PropertyName: '_applications',
        EntityName: 'MJ: Applications',
        Filter: `Status = 'Active'`,
        CacheLocal: true,
      },
    ];
    await this.Load(configs, provider, forceRefresh, contextUser);
    await this.ensureBrandKitEngineLoaded(forceRefresh, contextUser, provider);
  }

  /**
   * Synchronous projection of the matching (or default) Active theme's published design, seeds,
   * and logos. Preserves backwards compatibility for synchronous callers.
   */
  public GetPublicLoginScreen(scope?: LoginScreenScope): PublicLoginScreen {
    const target = this.resolveScopeTarget(scope);
    if (!target.Theme) {
      return EMPTY_PUBLIC_LOGIN_SCREEN;
    }
    return PublicLoginScreenFromTheme(target.Theme);
  }

  /**
   * Full scoped pre-auth resolution for `GET /auth/login-screen`.
   *
   * Resolution order:
   * 1. Validated `AppSlug` matching an Active `MJ: Brands.Slug` or `MJ: Applications.Path` /
   *    `AgentSettings.BrowserExtension.BrandSlug`.
   * 2. Validated `Host` matching an `Active`/`Verified` `MJ: Page Domains.Hostname` linked to an Active Brand.
   * 3. Default Active `MJ: Themes` (`IsDefault = 1`).
   *
   * When a Brand Kit is associated with the matched theme, brand, or application, resolves
   * Brand Kit seeds and logos via {@link ThemeEngine.ResolveThemeWithBrandKit} and passes the
   * result through {@link SanitizePublicLoginScreen} so only strictly safe, public branding
   * fields leave the server.
   */
  public async ResolvePublicLoginScreen(
    scope?: LoginScreenScope,
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<ScopedPublicLoginScreen> {
    const target = this.resolveScopeTarget(scope);
    const screen = await this.resolveBrandingForTarget(target);
    const authProviders = this.getPublicAuthProviders(target.PreferredAuthProvider);
    const displayName = SanitizePublicDisplayName(target.DisplayName ?? screen.ThemeName);
    const explorerUrl = NormalizePublicExplorerUrl(env['MJ_EXPLORER_URL']);
    return {
      ThemeName: SanitizePublicDisplayName(screen.ThemeName),
      Design: screen.Design,
      Seeds: screen.Seeds,
      Logos: screen.Logos,
      DisplayName: displayName,
      AuthProviders: authProviders,
      ExplorerUrl: explorerUrl,
    };
  }

  /**
   * Resolves the winning `(Theme, BrandKitId, DisplayName, PreferredAuthProvider)` tuple for a
   * request scope, falling back cleanly to the system default theme when nothing matches.
   */
  private resolveScopeTarget(scope?: LoginScreenScope): ResolvedScopeTarget {
    const appSlug = NormalizeAppSlug(scope?.AppSlug);
    if (appSlug) {
      const fromSlug = this.matchByAppSlug(appSlug);
      if (fromSlug) {
        return fromSlug;
      }
    }

    const host = NormalizePageHostname(scope?.Host);
    if (host) {
      const fromHost = this.matchByHost(host);
      if (fromHost) {
        return fromHost;
      }
    }

    return this.buildDefaultTarget();
  }

  private matchByAppSlug(appSlug: string): ResolvedScopeTarget | null {
    const brand = this.findActiveBrandBySlug(appSlug);
    if (brand) {
      return this.buildTargetForBrand(brand);
    }

    const app = this.findActiveApplicationBySlug(appSlug);
    if (app) {
      return this.buildTargetForApplication(app);
    }

    return null;
  }

  private matchByHost(host: string): ResolvedScopeTarget | null {
    const domain = this.pageDomains.find(
      (d) => (d.Status === 'Active' || d.Status === 'Verified') && NormalizePageHostname(d.Hostname) === host,
    );
    if (!domain?.BrandID) {
      return null;
    }
    const brand = this.brandKitSource.Brands.find(
      (b) => b.Status === 'Active' && UUIDsEqual(b.ID, domain.BrandID),
    );
    return brand ? this.buildTargetForBrand(brand) : null;
  }

  private buildTargetForBrand(brand: MJBrandEntity): ResolvedScopeTarget {
    const kits = this.brandKitSource.GetKitsForBrand(brand.ID).filter((k) => k.Status === 'Active');
    const kitIds = new UUIDSet(kits.map((k) => k.ID));
    const linkedTheme = this.themes.find((t) => t.BrandKitID != null && kitIds.Has(t.BrandKitID)) ?? null;
    const primaryKit = kits[0] ?? null;

    if (linkedTheme) {
      return {
        Theme: linkedTheme,
        BrandKitId: this.usableBrandKitId(linkedTheme.BrandKitID ?? primaryKit?.ID),
        DisplayName: brand.Name,
        ThemeNameFallback: linkedTheme.Name,
        PreferredAuthProvider: null,
      };
    }

    if (primaryKit) {
      return {
        Theme: null,
        BrandKitId: primaryKit.ID,
        DisplayName: brand.Name,
        ThemeNameFallback: primaryKit.Name ?? brand.Name,
        PreferredAuthProvider: null,
      };
    }

    // Active brand with no kits or themes yet: keep system default styling with the brand's display name.
    const defaultTheme = this.findDefaultTheme();
    return {
      Theme: defaultTheme,
      BrandKitId: this.usableBrandKitId(defaultTheme?.BrandKitID),
      DisplayName: brand.Name,
      ThemeNameFallback: defaultTheme?.Name ?? brand.Name,
      PreferredAuthProvider: null,
    };
  }

  private buildTargetForApplication(app: MJApplicationEntity): ResolvedScopeTarget {
    const ext = this.parseApplicationExtensionConfig(app);
    const brandKitId = this.usableBrandKitId(ext?.BrandKitID);
    const preferredAuthProvider = typeof ext?.DefaultAuthProvider === 'string' && ext.DefaultAuthProvider.trim().length > 0
      ? ext.DefaultAuthProvider.trim().toLowerCase()
      : null;

    if (brandKitId) {
      const linkedTheme = this.themes.find((t) => t.BrandKitID != null && UUIDsEqual(t.BrandKitID, brandKitId)) ?? null;
      return {
        Theme: linkedTheme,
        BrandKitId: brandKitId,
        DisplayName: app.Name,
        ThemeNameFallback: linkedTheme?.Name ?? app.Name,
        PreferredAuthProvider: preferredAuthProvider,
      };
    }

    const defaultTheme = this.findDefaultTheme();
    return {
      Theme: defaultTheme,
      BrandKitId: this.usableBrandKitId(defaultTheme?.BrandKitID),
      DisplayName: app.Name,
      ThemeNameFallback: defaultTheme?.Name ?? app.Name,
      PreferredAuthProvider: preferredAuthProvider,
    };
  }

  private buildDefaultTarget(): ResolvedScopeTarget {
    const defaultTheme = this.findDefaultTheme();
    return {
      Theme: defaultTheme,
      BrandKitId: this.usableBrandKitId(defaultTheme?.BrandKitID),
      DisplayName: defaultTheme?.Name ?? null,
      ThemeNameFallback: defaultTheme?.Name ?? null,
      PreferredAuthProvider: null,
    };
  }

  private async resolveBrandingForTarget(
    target: ResolvedScopeTarget,
    allowDefaultFallback: boolean = true,
  ): Promise<PublicLoginScreen> {
    const brandKitId = target.BrandKitId?.trim() ?? '';
    if (brandKitId.length === 0) {
      return target.Theme ? PublicLoginScreenFromTheme(target.Theme) : EMPTY_PUBLIC_LOGIN_SCREEN;
    }

    try {
      const input = this.buildThemeBrandKitInput(target, brandKitId);
      const resolved = await ThemeEngine.ResolveThemeWithBrandKit(input, {
        brandKitResolver: this.getBrandKitResolver(),
      });

      // If no Theme row existed and the Brand Kit itself could not resolve (missing or inactive),
      // fall back through the default target so defaultTheme.LoginScreen and defaultTheme.BrandKitID both apply.
      if (!target.Theme && !resolved.brandKit) {
        return allowDefaultFallback
          ? this.resolveBrandingForTarget(this.buildDefaultTarget(), false)
          : EMPTY_PUBLIC_LOGIN_SCREEN;
      }

      return SanitizePublicLoginScreen({
        ThemeName: target.Theme?.Name ?? target.ThemeNameFallback,
        Design: target.Theme ? ParseLoginDesign(target.Theme.LoginScreen) : null,
        Seeds: resolved.seeds,
        Logos: resolved.logos,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] Failed to resolve Brand Kit '${brandKitId}' for login screen: ${message}`);
      if (target.Theme) {
        return PublicLoginScreenFromTheme(target.Theme);
      }
      return allowDefaultFallback
        ? this.resolveBrandingForTarget(this.buildDefaultTarget(), false)
        : EMPTY_PUBLIC_LOGIN_SCREEN;
    }
  }

  private buildThemeBrandKitInput(target: ResolvedScopeTarget, brandKitId: string): ThemeBrandKitInput {
    const theme = target.Theme;
    if (theme) {
      return {
        ID: theme.ID,
        Name: theme.Name,
        Seeds: theme.Seeds,
        Overrides: theme.Overrides ?? null,
        CustomCSS: null,
        BrandKitID: brandKitId,
        LightMarkURL: theme.LightMarkURL ?? null,
        DarkMarkURL: theme.DarkMarkURL ?? null,
        WordmarkURL: theme.WordmarkURL ?? null,
        MonochromeURL: theme.MonochromeURL ?? null,
      };
    }

    return {
      ID: 'login-screen-brand-kit',
      Name: target.ThemeNameFallback ?? undefined,
      Seeds: MJ_DEFAULT_SEEDS,
      BrandKitID: brandKitId,
    };
  }

  private getPublicAuthProviders(preferredDriverClass: string | null): PublicAuthProviderInfo[] {
    try {
      const catalog = this._authProvidersOverride
        ? this._authProvidersOverride()
        : AuthProviderEngine.Instance.GetPublicCatalog();
      if (!preferredDriverClass) {
        return catalog.map((p) => ({ ...p }));
      }
      const hasPreferred = catalog.some((p) => p.driverClass.toLowerCase() === preferredDriverClass);
      if (!hasPreferred) {
        return catalog.map((p) => ({ ...p }));
      }
      return catalog.map((p) => ({
        ...p,
        isDefault: p.driverClass.toLowerCase() === preferredDriverClass,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] Failed to read public auth provider catalog for login screen: ${message}`);
      return [];
    }
  }

  private findDefaultTheme(): MJThemeEntity | null {
    return this.themes.find((t) => t.IsDefault === true) ?? null;
  }

  private findActiveBrandBySlug(slug: string): MJBrandEntity | null {
    return (
      this.brandKitSource.Brands.find(
        (b) => b.Status === 'Active' && typeof b.Slug === 'string' && b.Slug.trim().toLowerCase() === slug,
      ) ?? null
    );
  }

  private findActiveApplicationBySlug(slug: string): MJApplicationEntity | null {
    return (
      this.applications.find((app) => {
        if (app.Status !== 'Active') {
          return false;
        }
        if (typeof app.Path === 'string' && app.Path.trim().toLowerCase() === slug) {
          return true;
        }
        const ext = this.parseApplicationExtensionConfig(app);
        return typeof ext?.BrandSlug === 'string' && ext.BrandSlug.trim().toLowerCase() === slug;
      }) ?? null
    );
  }

  private parseApplicationExtensionConfig(
    app: MJApplicationEntity,
  ): NonNullable<MJApplicationEntity_IAgentSettings['BrowserExtension']> | null {
    const raw = app.AgentSettings;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as MJApplicationEntity_IAgentSettings;
      const ext = parsed?.BrowserExtension;
      return ext && typeof ext === 'object' && !Array.isArray(ext) ? ext : null;
    } catch {
      return null;
    }
  }

  private async ensureBrandKitEngineLoaded(
    forceRefresh?: boolean,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<void> {
    if (this._brandKitSourceOverride) {
      return;
    }
    try {
      await BrandKitEngine.Instance.Config(forceRefresh, contextUser, provider);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] BrandKitEngine preload skipped for LoginScreenEngine: ${message}`);
    }
  }

  private usableBrandKitId(raw: string | null | undefined): string | null {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed.length === 0) {
      return null;
    }
    return this.isBrandKitUsable(trimmed) ? trimmed : null;
  }

  private isBrandKitUsable(brandKitId: string): boolean {
    const kits = this.brandKitSource.BrandKits;
    if (!kits || kits.length === 0) {
      return true;
    }
    const kit = kits.find((k) => UUIDsEqual(k.ID, brandKitId));
    if (!kit) {
      return true;
    }
    if (kit.Status !== 'Active') {
      return false;
    }
    return this.isOwningBrandActive(kit.BrandID);
  }

  private isOwningBrandActive(brandId: string | null | undefined): boolean {
    if (!brandId) {
      return true;
    }
    const brand = this.brandKitSource.Brands.find((b) => UUIDsEqual(b.ID, brandId));
    return !brand || brand.Status === 'Active';
  }

  private isActiveBrandKitSnapshot(snapshot: BrandKitResolvedSnapshot | null): boolean {
    if (!snapshot) {
      return false;
    }
    const withStatus = snapshot as BrandKitSnapshotWithStatus;
    const kitStatus = withStatus.BrandKit?.Status;
    if (typeof kitStatus === 'string' && kitStatus !== 'Active') {
      return false;
    }
    const brandStatus = withStatus.Brand?.Status;
    if (typeof brandStatus === 'string' && brandStatus !== 'Active') {
      return false;
    }
    return this.isOwningBrandActive(withStatus.BrandKit?.BrandID);
  }

  private getBrandKitResolver(): BrandKitResolver | null {
    const baseResolver: BrandKitResolver | null = this._brandKitSourceOverride
      ? { ResolveBrandKit: (opts) => this._brandKitSourceOverride!.ResolveBrandKit(opts) }
      : (ThemeEngine.GetBrandKitResolver() ?? BrandKitEngine.Instance);
    if (!baseResolver) {
      return null;
    }
    return {
      ResolveBrandKit: async (opts) => {
        if (opts.brandKitId && !this.isBrandKitUsable(opts.brandKitId)) {
          return null;
        }
        const snapshot = await baseResolver.ResolveBrandKit(opts);
        return this.isActiveBrandKitSnapshot(snapshot) ? snapshot : null;
      },
    };
  }

  private get brandKitSource(): LoginScreenBrandKitSource {
    if (this._brandKitSourceOverride) {
      return this._brandKitSourceOverride;
    }
    return {
      Brands: BrandKitEngine.Instance?.Brands ?? [],
      BrandKits: BrandKitEngine.Instance?.BrandKits ?? [],
      GetKitsForBrand: (brandId) => BrandKitEngine.Instance?.GetKitsForBrand(brandId) ?? [],
      ResolveBrandKit: (opts) => BrandKitEngine.Instance.ResolveBrandKit(opts),
    };
  }

  private get themes(): MJThemeEntity[] {
    return this.GetConfigData<MJThemeEntity>('_themes').filter((t) => t.Status === 'Active');
  }

  private get pageDomains(): MJPageDomainEntity[] {
    return this.GetConfigData<MJPageDomainEntity>('_pageDomains');
  }

  private get applications(): MJApplicationEntity[] {
    return this.GetConfigData<MJApplicationEntity>('_applications');
  }
}
