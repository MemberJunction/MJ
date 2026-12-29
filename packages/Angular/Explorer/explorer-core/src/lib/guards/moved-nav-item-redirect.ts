import { inject } from '@angular/core';
import { Router } from '@angular/router';
import type { CanMatchFn, RedirectFunction, Route, UrlTree } from '@angular/router';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { ResolveMovedNavItem, ResolveRetiredApplication } from '@memberjunction/ng-shared';

/**
 * True when a request for the nav item moves for this user: the old app no longer has the nav item (or was
 * retired) and the user has the new app ({@link ResolveMovedNavItem}). Waits for the user's app list.
 */
async function movedNavItemApplies(appManager: ApplicationManager, fromApplication: string, fromNavItem: string): Promise<boolean> {
  await appManager.WhenReady();
  return (await ResolveMovedNavItem(fromApplication, fromNavItem, appManager.GetAllApps())) !== null;
}

/**
 * A `canMatch` guard that matches only when the nav item's move applies for the user: the old app no longer has the
 * nav item and the user has the new app (`MOVED_NAV_ITEMS` in ng-shared). It waits for the user's app list, so a
 * cold load decides on the loaded list.
 */
export function MovedNavItemGuard(fromApplication: string, fromNavItem: string): CanMatchFn {
  return () => movedNavItemApplies(inject(ApplicationManager), fromApplication, fromNavItem);
}

/**
 * Parameterized `canMatch` guard covering any moved nav item entry in `MOVED_NAV_ITEMS` (including links
 * from retired/consolidated apps like `/app/agent-feedback/All%20Feedback` or `/app/permissions/Audit%20Log`).
 */
export const AnyMovedNavItemGuard: CanMatchFn = async (_route, segments) => {
  if (segments.length < 3) {
    return false;
  }
  const appManager = inject(ApplicationManager);
  await appManager.WhenReady();
  const appSegment = decodeURIComponent(segments[1].path);
  const navSegment = decodeURIComponent(segments[2].path);
  return (await ResolveMovedNavItem(appSegment, navSegment, appManager.GetAllApps())) !== null;
};

/**
 * Parameterized `canMatch` guard matching app-only URLs (`/app/<retired-app>`) whose `FromApplicationRetired`
 * entry points to a consolidated active application.
 */
export const RetiredAppRedirectGuard: CanMatchFn = async (_route, segments) => {
  if (segments.length !== 2) {
    return false;
  }
  const appManager = inject(ApplicationManager);
  await appManager.WhenReady();
  const appSegment = decodeURIComponent(segments[1].path);
  return ResolveRetiredApplication(appSegment, appManager.GetAllApps()) !== null;
};

/** Computes the canonical destination `/app/:slug/:navItem` URL path for an active target application. */
function targetAppSlug(app: { Name: string; Path?: string }): string {
  const path = app.Path?.trim();
  if (path) {
    return path;
  }
  return app.Name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Merges destination default query params (if any) with incoming link query params (incoming wins). */
function mergeRedirectQueryParams(
  incoming: Record<string, string>,
  defaults?: Record<string, string>,
): Record<string, string> {
  return defaults ? { ...defaults, ...incoming } : incoming;
}

/** A redirect to `url` that keeps the link's query params and fragment. */
function redirectKeepingQueryParams(url: string): RedirectFunction {
  return ({ queryParams, fragment }) => inject(Router).createUrlTree([url], { queryParams, fragment: fragment ?? undefined });
}

/** Redirects `/app/:appName/:navItemName` dynamically to its moved target, preserving query params & fragment. */
const redirectMovedNavItemDynamic: RedirectFunction = async ({ params, queryParams, fragment }): Promise<UrlTree> => {
  const router = inject(Router);
  const appManager = inject(ApplicationManager);
  const apps = appManager.GetAllApps();
  const appParam = decodeURIComponent(String(params['appName'] ?? ''));
  const navParam = decodeURIComponent(String(params['navItemName'] ?? ''));
  const match = await ResolveMovedNavItem(appParam, navParam, apps);
  if (match) {
    const dest = `/app/${targetAppSlug(match.App)}/${match.Move.ToNavItem}`;
    return router.createUrlTree([dest], {
      queryParams: mergeRedirectQueryParams(queryParams, match.Move.ToQueryParams),
      fragment: fragment ?? undefined,
    });
  }
  const resolved = ResolveRetiredApplication(appParam, apps);
  if (resolved) {
    const dest = `/app/${targetAppSlug(resolved.App)}/${resolved.Move.ToNavItem}`;
    return router.createUrlTree([dest], {
      queryParams: mergeRedirectQueryParams(queryParams, resolved.Move.ToQueryParams),
      fragment: fragment ?? undefined,
    });
  }
  return router.parseUrl('/');
};

/** Redirects `/app/:appName` for retired/renamed apps to their consolidated target nav item. */
const redirectRetiredAppDynamic: RedirectFunction = ({ params, queryParams, fragment }) => {
  const router = inject(Router);
  const appManager = inject(ApplicationManager);
  const appParam = decodeURIComponent(String(params['appName'] ?? ''));
  const resolved = ResolveRetiredApplication(appParam, appManager.GetAllApps());
  if (!resolved) {
    return router.parseUrl('/');
  }
  const dest = `/app/${targetAppSlug(resolved.App)}/${resolved.Move.ToNavItem}`;
  return router.createUrlTree([dest], {
    queryParams: mergeRedirectQueryParams(queryParams, resolved.Move.ToQueryParams),
    fragment: fragment ?? undefined,
  });
};

/**
 * A link to Data Explorer's Dashboards page opens the Library of the Dashboards app when the move applies: Data
 * Explorer no longer has a Dashboards nav item and the user has the Dashboards app. Otherwise the guard does not
 * match, and the link goes on to the app navigation route.
 * The redirect is in a child route because Angular runs no guard on a route that has `redirectTo`.
 */
export const DATA_EXPLORER_DASHBOARDS_ROUTE: Route = {
  path: 'app/data-explorer/Dashboards',
  pathMatch: 'full',
  canMatch: [MovedNavItemGuard('Data Explorer', 'Dashboards')],
  children: [{ path: '', pathMatch: 'full', redirectTo: redirectKeepingQueryParams('/app/dashboards/Library') }],
};

/**
 * A link to Chat's legacy `Tasks` nav item opens `Agent Activity` in the Chat app (preserving query
 * parameters like `?taskId=...` and fragment) when the move applies.
 */
export const CHAT_TASKS_ROUTE: Route = {
  path: 'app/chat/Tasks',
  pathMatch: 'full',
  canMatch: [MovedNavItemGuard('Chat', 'Tasks')],
  children: [{ path: '', pathMatch: 'full', redirectTo: redirectKeepingQueryParams('/app/chat/Agent Activity') }],
};

/**
 * A link to Chat's legacy `Collections` nav item opens `Library` in the Chat app (preserving query
 * parameters like `?collectionId=...&artifactId=...` and fragment) when the move applies.
 */
export const CHAT_COLLECTIONS_ROUTE: Route = {
  path: 'app/chat/Collections',
  pathMatch: 'full',
  canMatch: [MovedNavItemGuard('Chat', 'Collections')],
  children: [{ path: '', pathMatch: 'full', redirectTo: redirectKeepingQueryParams('/app/chat/Library') }],
};

/**
 * Catch-all redirect route placed right before `app/:appName/:navItemName` to forward legacy nav-item links
 * from consolidated or retired applications while preserving query params and fragment.
 */
export const MOVED_NAV_ITEM_REDIRECT_ROUTE: Route = {
  path: 'app/:appName/:navItemName',
  pathMatch: 'full',
  canMatch: [AnyMovedNavItemGuard],
  children: [{ path: '', pathMatch: 'full', redirectTo: redirectMovedNavItemDynamic }],
};

/**
 * Catch-all redirect route placed right before `app/:appName` to forward retired application root links
 * (`/app/agent-feedback`, `/app/file-browser`, `/app/realtime-recordings`, `/app/login-studio`,
 * `/app/theme-studio`, `/app/permissions`, `/app/credentials`) while preserving query params and fragment.
 */
export const RETIRED_APP_REDIRECT_ROUTE: Route = {
  path: 'app/:appName',
  pathMatch: 'full',
  canMatch: [RetiredAppRedirectGuard],
  children: [{ path: '', pathMatch: 'full', redirectTo: redirectRetiredAppDynamic }],
};
