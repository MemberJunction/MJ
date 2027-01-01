import type { ActivatedRouteSnapshot, Route } from '@angular/router';

/**
 * Angular route `data` key that marks a route as a standalone page rendered without Explorer shell
 * chrome or the Explorer login wall (e.g. `data: { standalonePage: true }`).
 */
export const STANDALONE_PAGE_ROUTE_DATA_KEY = 'standalonePage';

/**
 * Optional Angular route `data` key indicating that a standalone public page handles all its data
 * anonymously and should skip Explorer's eager auth/metadata workspace initialization on boot.
 */
export const SKIP_EXPLORER_AUTH_INIT_ROUTE_DATA_KEY = 'skipExplorerAuthInit';

/**
 * Routes Explorer renders on their own: no shell, no login screen, whether or not anyone is signed in.
 * Each page handles its own sign-in state (or runs completely anonymously).
 *
 * - `/oauth/callback` finishes an MCP OAuth sign-in.
 * - `/office/connect` is the Excel add-in's sign-in window. It runs inside an Office dialog, so it
 *   must not load the shell, and it offers its own Sign in button.
 * - `/guest/artifact` renders a frozen read-only shared artifact snapshot for external guests without login.
 * - `/meet` (`/meet/:code`) and `/guest/meet` render standalone unauthenticated external guest meeting lobbies
 *   and rooms without booting the full Explorer navigation chrome or OAuth login wall.
 * - `/book` (`/book/:profile/:event`, `/book/manage/:token`) renders standalone Public & Team Booking Links
 *   using zero-leak public booking endpoints without booting Explorer chrome or redirecting back to tabs.
 * - `/p` (`/p/<slug>`) and `/pages` (`/pages/<slug>`) cover standalone MJ Pages public routes so Explorer
 *   never strips or redirects public page URLs back to Explorer tabs.
 */
export const STANDALONE_ROUTE_PATHS: readonly string[] = [
  '/oauth/callback',
  '/office/connect',
  '/guest/artifact',
  '/meet',
  '/guest/meet',
  '/book',
  '/p',
  '/pages',
];

/**
 * Standalone public routes that operate completely anonymously and must not trigger Explorer's
 * auth session restoration or IdP redirect loops on initial boot.
 */
export const ANONYMOUS_STANDALONE_ROUTE_PATHS: readonly string[] = [
  '/book',
  '/p',
  '/pages',
];

/**
 * True when any active route in an Angular `ActivatedRouteSnapshot` tree declares
 * `data: { standalonePage: true }`.
 */
export function IsActivatedRouteStandalone(snapshot: ActivatedRouteSnapshot | null | undefined): boolean {
  return hasActivatedRouteDataFlag(snapshot, STANDALONE_PAGE_ROUTE_DATA_KEY);
}

/**
 * True when `url` is a standalone route — either matching {@link STANDALONE_ROUTE_PATHS} or a route
 * registered in `routes` with `data: { standalonePage: true }`. Accepts a router URL or a browser
 * path, with or without a query string or fragment.
 *
 * @param url The path to test, such as `NavigationEnd.urlAfterRedirects` or `location.pathname`.
 * @param basePath The app's base href path (for example `/explorer`), stripped from `url` first so a
 *   browser path from an app deployed under a sub-path still matches. Router URLs never include it.
 * @param routes Optional Angular Router config (`router.config`) inspected for declarative
 *   `data: { standalonePage: true }` routes.
 */
export function IsStandaloneRoute(
  url: string,
  basePath = '',
  routes?: readonly Route[],
): boolean {
  const path = normalizePath(stripBasePath(url.split(/[?#]/)[0] ?? '', basePath));
  if (matchesAnyPrefix(path, STANDALONE_ROUTE_PATHS)) {
    return true;
  }
  if (routes && routes.length > 0) {
    return matchesConfiguredRouteFlag(path, routes, STANDALONE_PAGE_ROUTE_DATA_KEY);
  }
  return false;
}

/**
 * True when the current standalone route should skip Explorer's eager `SetupAuth()` session
 * restoration on boot (e.g. `/book/...`, `/p/...`, `/pages/...`, or any route declaring
 * `data: { standalonePage: true, skipExplorerAuthInit: true }`).
 */
export function ShouldSkipExplorerAuthInit(
  url: string,
  basePath = '',
  routes?: readonly Route[],
  snapshot?: ActivatedRouteSnapshot | null,
): boolean {
  if (hasActivatedRouteDataFlag(snapshot, SKIP_EXPLORER_AUTH_INIT_ROUTE_DATA_KEY)) {
    return true;
  }
  const path = normalizePath(stripBasePath(url.split(/[?#]/)[0] ?? '', basePath));
  if (matchesAnyPrefix(path, ANONYMOUS_STANDALONE_ROUTE_PATHS)) {
    return true;
  }
  if (routes && routes.length > 0) {
    return matchesConfiguredRouteFlag(path, routes, SKIP_EXPLORER_AUTH_INIT_ROUTE_DATA_KEY);
  }
  return false;
}

function hasActivatedRouteDataFlag(
  snapshot: ActivatedRouteSnapshot | null | undefined,
  flagKey: string,
): boolean {
  if (!snapshot) {
    return false;
  }
  if (snapshot.data?.[flagKey] === true || snapshot.routeConfig?.data?.[flagKey] === true) {
    return true;
  }
  if (!snapshot.children || snapshot.children.length === 0) {
    return false;
  }
  return snapshot.children.some((child) => hasActivatedRouteDataFlag(child, flagKey));
}

function matchesAnyPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((route) => path === route || path.startsWith(`${route}/`));
}

function normalizePath(rawPath: string): string {
  const withLeadingSlash = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  let end = withLeadingSlash.length;
  while (end > 1 && withLeadingSlash.charCodeAt(end - 1) === 47) {
    end--;
  }
  return withLeadingSlash.slice(0, end);
}

function stripBasePath(path: string, basePath: string): string {
  let end = basePath.length;
  while (end > 0 && basePath.charCodeAt(end - 1) === 47) {
    end--;
  }
  const base = basePath.slice(0, end);
  if (!base) {
    return path;
  }
  if (path === base) {
    return '/';
  }
  if (!path.startsWith(`${base}/`)) {
    return path;
  }
  return path.slice(base.length);
}

function matchesConfiguredRouteFlag(
  normalizedPath: string,
  routes: readonly Route[],
  flagKey: string,
  parentSegments: readonly string[] = [],
  parentHasFlag = false,
): boolean {
  const urlSegments = normalizedPath.split('/').filter(Boolean);
  for (const route of routes) {
    if (typeof route.path !== 'string') {
      continue;
    }
    const routeSegments = route.path.split('/').filter(Boolean);
    const combinedSegments = [...parentSegments, ...routeSegments];
    const hasFlag = parentHasFlag || route.data?.[flagKey] === true;

    if (
      hasFlag &&
      (combinedSegments.length > 0 || normalizedPath === '/') &&
      matchRouteSegments(urlSegments, combinedSegments, route.pathMatch === 'full' || !route.children?.length)
    ) {
      return true;
    }
    if (route.children && route.children.length > 0) {
      if (matchesConfiguredRouteFlag(normalizedPath, route.children, flagKey, combinedSegments, hasFlag)) {
        return true;
      }
    }
  }
  return false;
}

function matchRouteSegments(
  urlSegments: readonly string[],
  patternSegments: readonly string[],
  requireExactLength: boolean,
): boolean {
  if (patternSegments.length === 0) {
    return requireExactLength ? urlSegments.length === 0 : true;
  }
  if (patternSegments[patternSegments.length - 1] === '**') {
    const prefix = patternSegments.slice(0, -1);
    if (urlSegments.length < prefix.length) {
      return false;
    }
    return prefix.every((seg, idx) => seg.startsWith(':') || seg === urlSegments[idx]);
  }
  if (requireExactLength ? urlSegments.length !== patternSegments.length : urlSegments.length < patternSegments.length) {
    return false;
  }
  return patternSegments.every((seg, idx) => seg.startsWith(':') || seg === urlSegments[idx]);
}
