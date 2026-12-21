import type { Type } from '@angular/core';
import {
  BuildLoginScreenURL as CoreBuildLoginScreenURL,
  BuildLowercaseSlugPath as CoreBuildLowercaseSlugPath,
  BuildSignInURL as CoreBuildSignInURL,
  IsPublicPagePath as CoreIsPublicPagePath,
  IsValidPageSlug,
  ParsePublicPagePath as CoreParsePublicPagePath,
  PUBLIC_PAGE_PATH_PREFIX as CORE_PUBLIC_PAGE_PATH_PREFIX,
  FindHostnamePublicPageRoute as CoreFindHostnamePublicPageRoute,
  ResolveHostnameAppPath as CoreResolveHostnameAppPath,
  ResolveHostnamePublicPagePath as CoreResolveHostnamePublicPagePath,
  ResolvePublicMJAPIURL as CoreResolvePublicMJAPIURL,
  type BuildSignInURLOptions,
  type HostnamePublicPageRoute,
  type PublicHostEnvironmentLike,
  type PublicPagePath as CorePublicPagePath,
} from '@memberjunction/public-pages-core';

/** One public page from an installed Open App, as listed in the host's generated `PUBLIC_PAGES`. */
export interface PublicPage {
  /** The URL segment after `/p/`. Lower case letters, digits and hyphens. */
  Slug: string;
  /** The Open App that owns the page. */
  AppName: string;
  /** True when the page also answers addresses under its slug (`/p/<slug>/...`). */
  SubPaths?: boolean;
  Role?: undefined;
  /** Loads the page's standalone component from its own chunk. */
  Load: () => Promise<Type<unknown>>;
}

/** An error page from an installed Open App. The host shows it for a wrong address in its folder. */
export interface PublicErrorPage {
  Role: 'error';
  /** The folder under `/p/` that the error page covers, such as `docs` or `docs/guides`. Empty for all of `/p/`. */
  Scope: string;
  /** The Open App that owns the error page. */
  AppName: string;
  /** Loads the error page's standalone component from its own chunk. */
  Load: () => Promise<Type<unknown>>;
}

/** An element of the host's generated `PUBLIC_PAGES`. */
export type PublicPageEntry = PublicPage | PublicErrorPage;

/** The part of the host app's environment that the public host reads (compatible with the core `PublicHostEnvironmentLike`). */
export interface PublicHostEnvironment extends PublicHostEnvironmentLike {
  GRAPHQL_URI: string;
  MJAPI_URI?: string;
}

/** What the public host gets from the host app. */
export interface PublicHostConfig {
  Environment: PublicHostEnvironment;
  PublicPages: readonly PublicPageEntry[];
  /**
   * Optional bare-root (`/`) hostname-to-public-page routes (e.g. mapping `example.com` and
   * `*.example.com` to `/p/catalog`). Skipped for OAuth callbacks, `?signin=1`, and when
   * {@link HasCachedSession} returns true. A route's optional `AppPath` (e.g. `/app/catalog`)
   * is where a skipped `?signin=1` or cached-session visit goes in Explorer.
   */
  HostnameRoutes?: readonly HostnamePublicPageRoute[];
  /**
   * Optional pre-auth session check. When provided and returning true, bare-root visits skip
   * {@link HostnameRoutes} so signed-in users proceed directly to Explorer.
   */
  HasCachedSession?: () => boolean;
}

/**
 * Every public page lives under this path. Explorer never uses it. The value (and every path, slug
 * and URL helper below) comes from `@memberjunction/public-pages-core`, the same L0 library
 * MJServer's `PagesEdgeRouter` uses, so browser and server can never disagree.
 */
export const PUBLIC_PAGE_PATH_PREFIX: string = CORE_PUBLIC_PAGE_PATH_PREFIX;

/** The parts of a public page address (`/p/<slug>/<sub-path>`). Same shape as the shared core type. */
export type PublicPagePath = CorePublicPagePath;

/** True when the path belongs to a public page and not to Explorer. */
export function IsPublicPagePath(pathname: string): boolean {
  return CoreIsPublicPagePath(pathname);
}

/** Reads the slug and the sub-path from a public page address. */
export function ParsePublicPagePath(pathname: string): PublicPagePath {
  return CoreParsePublicPagePath(pathname);
}

/** True when the slug is well formed: lower case letters and digits, words joined by single hyphens. */
export function IsValidPublicPageSlug(slug: string | null | undefined): slug is string {
  return IsValidPageSlug(slug);
}

/** True for an error page entry. */
export function IsPublicErrorPage(entry: PublicPageEntry): entry is PublicErrorPage {
  return entry.Role === 'error';
}

/** The page registered for a slug, or null. */
export function FindPublicPage(pages: readonly PublicPageEntry[], slug: string | null): PublicPage | null {
  if (!slug) {
    return null;
  }
  return pages.find((page): page is PublicPage => !IsPublicErrorPage(page) && page.Slug === slug) ?? null;
}

/**
 * The page that answers an address, or null. A page answers its own address, and the addresses
 * under it only when it has `SubPaths`.
 */
export function ResolvePublicPage(pages: readonly PublicPageEntry[], path: PublicPagePath): PublicPage | null {
  const page = FindPublicPage(pages, path.Slug);
  if (!page || (path.SubPath !== '' && !page.SubPaths)) {
    return null;
  }
  return page;
}

/**
 * The error page for an address: the one of the requested folder, then of each parent folder,
 * then of the root. Null when no installed app has one, so the host shows its own.
 */
export function FindPublicErrorPage(pages: readonly PublicPageEntry[], path: PublicPagePath): PublicErrorPage | null {
  const errorPages = pages.filter(IsPublicErrorPage);
  const segments = [path.Slug ?? '', ...path.SubPath.split('/')].filter(Boolean);
  for (let depth = segments.length; depth >= 0; depth--) {
    const scope = segments.slice(0, depth).join('/');
    const errorPage = errorPages.find(page => page.Scope === scope);
    if (errorPage) {
      return errorPage;
    }
  }
  return null;
}

/**
 * The same address with its slug in lower case. Null when the slug is already lower case, or
 * when its lower case text is not a slug (no page can match it).
 * The web host's rules match lower case slugs only.
 */
export function BuildLowercaseSlugPath(pathname: string): string | null {
  return CoreBuildLowercaseSlugPath(pathname);
}

/** Loads the component of a page or an error page. Rejects when its package does not export it. */
export async function LoadPublicPageComponent(page: PublicPageEntry): Promise<Type<unknown>> {
  const component: Type<unknown> | undefined = await page.Load();
  if (!component) {
    const name = IsPublicErrorPage(page) ? `error page '${page.Scope}'` : `page '${page.Slug}'`;
    throw new Error(`The package of public ${name} (app '${page.AppName}') does not export its component.`);
  }
  return component;
}

/**
 * The MJAPI base URL, without a trailing slash: `MJAPI_URI` when set, otherwise the GraphQL server's origin.
 * Matches how Explorer's login-screen loader finds MJAPI before sign-in.
 */
export function ResolvePublicMJAPIURL(environment: PublicHostEnvironment): string {
  return CoreResolvePublicMJAPIURL(environment);
}

/** The public route that returns the default theme's published sign-in page design. */
export function BuildLoginScreenURL(environment: PublicHostEnvironment): string {
  return CoreBuildLoginScreenURL(environment);
}

/** Explorer's root. A visitor with no session sees the sign-in screen there. */
export function BuildSignInURL(options?: BuildSignInURLOptions): string {
  return CoreBuildSignInURL(options);
}

/**
 * Starts the public host when the address is a public page (`/p/<slug>`), or when a bare-root
 * visit matches {@link PublicHostConfig.HostnameRoutes} (unless an OAuth callback, explicit
 * `?signin` opt-out, or cached session is present). When it returns true, the caller must not
 * start Explorer. An address with capital letters in its slug is sent to its lowercase form.
 * Its only static dependency is the zero-dependency, side-effect-free
 * `@memberjunction/public-pages-core` path helpers (tree-shaken to a few hundred bytes).
 */
export async function TryStartPublicPage(config: PublicHostConfig): Promise<boolean> {
  const pathname = IsPublicPagePath(window.location.pathname) ? window.location.pathname : applyHostnameRoute(config);
  if (!IsPublicPagePath(pathname)) {
    return false;
  }
  const lowercasePath = BuildLowercaseSlugPath(pathname);
  if (lowercasePath) {
    window.location.replace(lowercasePath + window.location.search + window.location.hash);
    return true;
  }
  try {
    // Dynamic import, lazy-route category: the public host is its own chunk, so Explorer never downloads it.
    const { StartPublicHost } = await import('./public-host.component');
    await StartPublicHost(config);
  } catch (error: unknown) {
    console.error('The public page could not start.', error);
  }
  return true;
}

/** The parts of the current address that hostname routing reads. */
function currentLocation(): { hostname: string; pathname: string; search: string; hash: string } {
  return {
    hostname: window.location.hostname ?? '',
    pathname: window.location.pathname,
    search: window.location.search ?? '',
    hash: window.location.hash ?? '',
  };
}

/** True when the host reports a cached session. A check that throws counts as no session. */
function hasCachedSession(config: PublicHostConfig): boolean {
  try {
    return Boolean(config.HasCachedSession?.());
  } catch {
    return false;
  }
}

/**
 * Applies {@link PublicHostConfig.HostnameRoutes} to an address that is not a public page, and
 * returns the path now in the address bar. A bare-root visit goes to the route's `/p/<slug>`;
 * one that belongs to Explorer (`?signin=1`, a cached session) goes to the route's `AppPath`.
 */
function applyHostnameRoute(config: PublicHostConfig): string {
  const routes = config.HostnameRoutes;
  if (!routes || routes.length === 0) {
    return window.location.pathname;
  }
  const location = currentLocation();
  const target =
    (hasCachedSession(config) ? null : CoreResolveHostnamePublicPagePath(location, routes)) ??
    CoreResolveHostnameAppPath(location, routes);
  if (!target) {
    return location.pathname;
  }
  window.history?.replaceState?.(null, '', target);
  return target.split(/[?#]/)[0] ?? location.pathname;
}

/** True when {@link PublicHostConfig.HostnameRoutes} sends this hostname's root to a public page. */
export function IsHostnameRoutedToPublicPage(config: PublicHostConfig, hostname: string): boolean {
  return CoreFindHostnamePublicPageRoute(hostname, config.HostnameRoutes ?? []) !== null;
}
