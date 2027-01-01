import { ComponentRef, Injectable, NgModule } from '@angular/core';
import { Routes, RouterModule, Resolve, ActivatedRouteSnapshot, RouterStateSnapshot, Router } from '@angular/router';
import {
  SingleRecordComponent,
  AuthGuardService as AuthGuard,
  AppLockGuardService as AppLockGuard
} from './public-api';
import { OAuthCallbackComponent } from './lib/oauth/oauth-callback.component';
import { ClaimRedeemComponent } from './lib/identity-claims/claim-redeem.component';
import { OfficeConnectComponent } from './lib/office/office-connect.component';
import { PublicArtifactGuestComponent } from './lib/public-guest/public-artifact-guest.component';
import { PublicMeetingGuestComponent } from './lib/public-guest/public-meeting-guest.component';
import { PublicBookingGuestComponent } from './lib/public-guest/public-booking-guest.component';
import { OFFICE_CONNECT_ROUTE_PATH } from '@memberjunction/excel-addin';
import {
  CHAT_COLLECTIONS_ROUTE,
  CHAT_TASKS_ROUTE,
  DATA_EXPLORER_DASHBOARDS_ROUTE,
  MOVED_NAV_ITEM_REDIRECT_ROUTE,
  RETIRED_APP_REDIRECT_ROUTE,
} from './lib/guards/moved-nav-item-redirect';
import { IsDashboardAuthorized } from './lib/guards/dashboard-authorization';
import { LogError, Metadata, StartupManager, IMetadataProvider, IsNewEntityRecordUrlId, NEW_RECORD_VALUES_QUERY_PARAM, CompositeKey } from '@memberjunction/core';
import { SharedService, SYSTEM_APP_ID, RECORDS_RESOURCE_TYPE, RecordTabQueryParams, FindMovedNavItem } from '@memberjunction/ng-shared';
import { DetachedRouteHandle, RouteReuseStrategy } from '@angular/router';
import { ApplicationManager, TabService, UserHasNavItemAuthorization } from '@memberjunction/ng-base-application';
import { MJGlobal, MJEventType } from '@memberjunction/global';
import { firstValueFrom, filter, take } from 'rxjs';

export class CustomReuseStrategy implements RouteReuseStrategy {
  StoredRoutes: { [key: string]: DetachedRouteHandleExt | null } = {};

  /** @deprecated Use {@link StoredRoutes}. */
  get storedRoutes(): { [key: string]: DetachedRouteHandleExt | null } {
    return this.StoredRoutes;
  }
  /** @deprecated Use {@link StoredRoutes}. */
  set storedRoutes(value: { [key: string]: DetachedRouteHandleExt | null }) {
    this.StoredRoutes = value;
  }

  // Determines if a route should be detached and stored
  ShouldDetach(route: ActivatedRouteSnapshot): boolean {
    // removed reference to the skip stuff from here - we don't use the skip stuff anymore, using generic conversations/chat now
    return false;
  }

  /** @deprecated Use {@link ShouldDetach}. */
  shouldDetach(route: ActivatedRouteSnapshot): boolean {
    return this.ShouldDetach(route);
  }

  // Stores the detached route
  Store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandleExt | null): void {
    if(!handle){
      return;
    }

    if (route.routeConfig && route.routeConfig.path) {
      this.StoredRoutes[route.routeConfig.path] = handle;
      this.callHook(handle, 'ngOnDetach');
    }
  }

  /** @deprecated Use {@link Store}. */
  store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandleExt | null): void {
    return this.Store(route, handle);
  }

  // Determines if a stored route should be reattached
  ShouldAttach(route: ActivatedRouteSnapshot): boolean {
    // Reattach if we have a stored route for the incoming route
    if (route.routeConfig?.path) {
      return !!route.routeConfig && !!this.StoredRoutes[route.routeConfig.path];
    }

    else return false;
  }

  /** @deprecated Use {@link ShouldAttach}. */
  shouldAttach(route: ActivatedRouteSnapshot): boolean {
    return this.ShouldAttach(route);
  }

  // Retrieves the stored route; null means no stored route for this path
  Retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    if (!route.routeConfig || (route.routeConfig.path && !this.StoredRoutes[route.routeConfig.path])) {
      return null;
    } 
    else if (route.routeConfig.path) {
      const path = this.StoredRoutes[route.routeConfig.path];
      if(path){
        this.callHook(path, 'ngOnAttach');
        return path;
      }
    }

    return null;
  }

  /** @deprecated Use {@link Retrieve}. */
  retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    return this.Retrieve(route);
  }

  // Determines if the route should be reused.
  // Query params are intentionally excluded — the shell handles query param
  // sub-navigation via NotifyQueryParamsChanged. Including them here would
  // cause the ResourceResolver to re-run on back/forward query param changes,
  // racing with the shell's syncWorkspaceWithUrl.
  ShouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === curr.routeConfig &&
           this.ObjectContentsEqual(future.params, curr.params);
  }

  /** @deprecated Use {@link ShouldReuseRoute}. */
  shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return this.ShouldReuseRoute(future, curr);
  }

  ObjectContentsEqual(obj1: any, obj2: any): boolean {
    if (obj1 === obj2) {
      return true; // exact same object
    }

    if (obj1 === null && obj2 !== null) {
      return false; // not the same object
    }

    if (obj1 === undefined && obj2 !== undefined) {
      return false; // not the same object
    }

    if (typeof obj1 === 'object' || typeof obj2 === 'object') {
      if (Object.keys(obj1).length !== Object.keys(obj2).length) {
        return false; // different number of keys
      }
  
      for (const key in obj1) {
        // check to see the type of the key, if it is an object, then we call this function recursively 
        // otherwise we do simple comparison
        if (typeof obj1[key] === 'object' && typeof obj2[key] === 'object') {
          if (!this.ObjectContentsEqual(obj1[key], obj2[key])) {
            return false; // any individual key not matching means the objects are different
          }
        }
        else if (obj1[key] !== obj2[key]) {
          return false; // any individual key not matching means the objects are different
        }
      }  
    }

    return true;
  }

  /** @deprecated Use {@link ObjectContentsEqual}. */
  objectContentsEqual(obj1: any, obj2: any): boolean {
    return this.ObjectContentsEqual(obj1, obj2);
  }

  private callHook(detachedTree: DetachedRouteHandleExt, hookName: 'ngOnDetach' | 'ngOnAttach'): void {
    if(!detachedTree || !hookName){
      return;
    }

    const componentRef = detachedTree.componentRef;
    if (componentRef && componentRef.instance && typeof componentRef.instance[hookName] === 'function') {
      componentRef.instance[hookName]();
    }
  }
}

function readNewRecordValuesQuery(queryParams: { [key: string]: string | string[] | undefined | null }): string | undefined {
  const raw = queryParams[NEW_RECORD_VALUES_QUERY_PARAM] ?? queryParams['newRecordValues'];
  if (raw == null) return undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

@Injectable({
  providedIn: 'root',
})
export class ResourceResolver implements Resolve<void> {
  private processedUrls = new Map<string, number>();
  private readonly URL_DEBOUNCE_MS = 100; // Allow same URL after 100ms
  private loggedInPromise: Promise<void> | null = null;

  /**
   * Optional explicit metadata provider. The shell calls
   * `setProvider(this.ProviderToUse)` after acquiring this resolver from DI.
   * Falls back to `Metadata.Provider` for single-provider apps.
   */
  private _provider: IMetadataProvider | null = null;

  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  constructor(
    private sharedService: SharedService,
    private router: Router,
    private appManager: ApplicationManager,
    private tabService: TabService
  ) {
    // Create a promise that resolves when the user is logged in and metadata is loaded
    this.loggedInPromise = this.waitForLogin();
  }

  /**
   * Wait for the LoggedIn event which indicates metadata is loaded.
   * Uses replay (true) to catch the event even if it already fired.
   */
  private async waitForLogin(): Promise<void> {
    await firstValueFrom(
      MJGlobal.Instance.GetEventListener(true).pipe(
        filter(event => event.event === MJEventType.LoggedIn),
        take(1)
      )
    );

    await StartupManager.Instance.Startup();

    await this.appManager.WhenReady();
  }

  async Resolve(route: ActivatedRouteSnapshot, state: RouterStateSnapshot): Promise<void> {
    // Wait for login/metadata to be ready before processing
    if (this.loggedInPromise) {
      await this.loggedInPromise;
    }

    // Prevent duplicate processing of the same URL within a short time window
    // This allows legitimate re-navigation to the same URL (like app switching)
    // while preventing rapid duplicate calls
    const now = Date.now();
    const lastProcessed = this.processedUrls.get(state.url);

    if (lastProcessed && (now - lastProcessed) < this.URL_DEBOUNCE_MS) {
      return;
    }

    this.processedUrls.set(state.url, now);

    // Check if this resolve should be suppressed (URL sync from tab click, not real navigation)
    if (this.tabService.ShouldSuppressResolve()) {
      this.tabService.ClearSuppressFlag();
      return;
    }

    const md = this.Provider;
    const applications = md.Applications;

    // Known resource types for app-scoped resource URLs
    const KNOWN_RESOURCE_TYPES = ['dashboard', 'record', 'view', 'query', 'report', 'artifact', 'search'];

    // Handle app-scoped resource navigation: /app/:appName/:resourceType/:param1/:param2?
    // This pattern supports resources opened within an app context (e.g., /app/home/dashboard/abc123).
    // Routes like `app/:appName/record/:param1/:param2` and `app/:appName/view/dynamic/:param2` store
    // `resourceType` in `route.data['resourceType']` rather than `route.params['resourceType']`.
    const rawResourceType = (route.params['resourceType'] ?? route.data?.['resourceType']) as string | undefined;
    if (route.params['appName'] !== undefined &&
        rawResourceType !== undefined &&
        KNOWN_RESOURCE_TYPES.includes(rawResourceType.toLowerCase())) {
      const appName = decodeURIComponent(route.params['appName']);
      const resourceType = rawResourceType.toLowerCase();
      const param1 = route.params['param1'] ?? (resourceType === 'view' && route.params['param2'] !== undefined ? 'dynamic' : undefined);
      const param2 = route.params['param2'];

      // Check app access
      const accessResult = this.appManager.CheckAppAccess(appName);
      if (accessResult.status !== 'accessible') {
        return;
      }

      // Get the app for its ID
      const app = this.appManager.GetAppByPath(appName) || this.appManager.GetAppByName(appName);
      if (!app) {
        LogError(`Application ${appName} not found in metadata`);
        return;
      }

      // Handle based on resource type
      switch (resourceType) {
        case 'dashboard': {
          // /app/:appName/dashboard/:dashboardId
          this.openDashboardRoute(app.ID, app.Name, param1, md);
          return;
        }

        case 'record': {
          // /app/:appName/record/:entityName/:recordId
          const entityName = decodeURIComponent(param1);
          const recordId = param2;
          const isNew = IsNewEntityRecordUrlId(recordId);
          const newRecordValues = readNewRecordValuesQuery(route.queryParams);

          const entityInfo = md.EntityByName(entityName);
          if (!entityInfo) {
            LogError(`Entity ${entityName} not found in metadata`);
            return;
          }

          const friendlyName = entityInfo.DisplayName || entityInfo.Name;
          let tabTitle: string;
          if (isNew) {
            tabTitle = `New ${friendlyName}`;
          } else {
            const pk = CompositeKey.FromURLSegment(entityInfo, recordId);
            const cachedName = md.GetCachedRecordNameOnlyIfCached(entityName, pk);
            tabTitle = cachedName || friendlyName;
          }

          this.tabService.OpenTab({
            ApplicationId: app.ID,
            Title: tabTitle,
            Configuration: {
              resourceType: RECORDS_RESOURCE_TYPE,
              Entity: entityName,
              recordId: isNew ? '' : recordId,
              isNew: isNew || undefined,
              NewRecordValues: newRecordValues,
              ...RecordTabQueryParams(route.queryParams),
              appName: app.Name,
              appId: app.ID
            },
            ResourceRecordId: isNew ? '' : recordId,
            IsPinned: false
          });
          return;
        }

        case 'view': {
          // /app/:appName/view/:viewId OR /app/:appName/view/dynamic/:entityName
          if (param1 === 'dynamic' && param2) {
            // Dynamic view: /app/:appName/view/dynamic/:entityName
            const entityName = decodeURIComponent(param2);
            const extraFilter = route.queryParams['ExtraFilter'] || route.queryParams['extraFilter'];
            const rawAbv = route.queryParams['AlternateBaseView'] ?? route.queryParams['alternateBaseView'] ?? route.queryParams['abv'];
            const alternateBaseView = typeof rawAbv === 'string' ? rawAbv : (Array.isArray(rawAbv) ? rawAbv[0] : undefined);
            const filterSuffix = (extraFilter || alternateBaseView) ? ' (Filtered)' : '';

            this.tabService.OpenTab({
              ApplicationId: app.ID,
              Title: `${entityName}${filterSuffix}`,
              Configuration: {
                resourceType: 'MJ: User Views',
                Entity: entityName,
                ExtraFilter: extraFilter,
                AlternateBaseView: alternateBaseView,
                isDynamic: true,
                recordId: 'dynamic',
                appName: app.Name,
                appId: app.ID
              },
              ResourceRecordId: 'dynamic',
              IsPinned: false
            });
          } else {
            // Saved view: /app/:appName/view/:viewId
            const viewId = param1;

            this.tabService.OpenTab({
              ApplicationId: app.ID,
              Title: `View - ${viewId}`,
              Configuration: {
                resourceType: 'MJ: User Views',
                viewId,
                recordId: viewId,
                appName: app.Name,
                appId: app.ID
              },
              ResourceRecordId: viewId,
              IsPinned: false
            });
          }
          return;
        }

        case 'query': {
          // /app/:appName/query/:queryId
          const queryId = param1;

          this.tabService.OpenTab({
            ApplicationId: app.ID,
            Title: `Query - ${queryId}`,
            Configuration: {
              resourceType: 'Queries',
              queryId,
              recordId: queryId,
              appName: app.Name,
              appId: app.ID
            },
            ResourceRecordId: queryId,
            IsPinned: false
          });
          return;
        }

        case 'artifact': {
          // /app/:appName/artifact/:artifactId
          const artifactId = param1;

          this.tabService.OpenTab({
            ApplicationId: app.ID,
            Title: `Artifact - ${artifactId}`,
            Configuration: {
              resourceType: 'Artifacts',
              artifactId,
              recordId: artifactId,
              appName: app.Name,
              appId: app.ID
            },
            ResourceRecordId: artifactId,
            IsPinned: false
          });
          return;
        }

        case 'search': {
          // /app/:appName/search/:searchInput
          const searchInput = decodeURIComponent(param1);
          const entityName = route.queryParams['Entity'] || '';

          this.tabService.OpenTab({
            ApplicationId: app.ID,
            Title: `Search: ${searchInput}`,
            Configuration: {
              resourceType: 'Search Results',
              Entity: entityName,
              SearchInput: searchInput,
              recordId: searchInput,
              appName: app.Name,
              appId: app.ID
            },
            ResourceRecordId: searchInput,
            IsPinned: false
          });
          return;
        }

        default:
          LogError(`Unknown resource type in app-scoped URL: ${resourceType}`);
          return;
      }
    }

    // Handle app-level navigation: /app/:appName (no nav item - app default)
    if (route.params['appName'] !== undefined && route.params['navItemName'] === undefined) {
      const appName = decodeURIComponent(route.params['appName']);

      // IMPORTANT: Check if user has access to this app BEFORE proceeding
      // Use the ApplicationManager's access check which respects UserApplication records
      const accessResult = this.appManager.CheckAppAccess(appName);

      if (accessResult.status !== 'accessible') {
        // User doesn't have access - let the shell component handle the error dialog
        // Don't create any tabs here
        return;
      }

      // Let the app create its default tab (will load default dashboard if no nav items)
      // The shell component will handle this after setting the active app
      // We don't need to do anything here - just return to allow the app to activate
      return;
    }

    // Handle app navigation: /app/:appName/:navItemName
    if (route.params['appName'] !== undefined && route.params['navItemName'] !== undefined) {
      this.resolveAppNavItemRoute(
        decodeURIComponent(route.params['appName']),
        decodeURIComponent(route.params['navItemName']),
        route.queryParams,
        md,
        applications,
      );
      return;
    }

    // Determine resource type and record ID based on the route path
    if (route.params['recordId'] !== undefined && route.params['entityName'] !== undefined) {
      // /resource/record/:entityName/:recordId
      const entityName = decodeURIComponent(route.params['entityName']);
      const recordId = route.params['recordId'];
      const isNew = IsNewEntityRecordUrlId(recordId);
      const newRecordValues = readNewRecordValuesQuery(route.queryParams);

      const entityInfo = md.EntityByName(entityName);
      if (!entityInfo) {
        LogError(`Entity ${entityName} not found in metadata`);
        return;
      }

      const friendlyName = entityInfo.DisplayName || entityInfo.Name;
      let tabTitle: string;
      if (isNew) {
        tabTitle = `New ${friendlyName}`;
      } else {
        const pk = CompositeKey.FromURLSegment(entityInfo, recordId);
        const cachedName = md.GetCachedRecordNameOnlyIfCached(entityName, pk);
        tabTitle = cachedName || friendlyName;
      }

      // Queue tab request via TabService
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: tabTitle,
        Configuration: {
          resourceType: RECORDS_RESOURCE_TYPE,
          Entity: entityName,
          recordId: isNew ? '' : recordId,
          isNew: isNew || undefined,
          NewRecordValues: newRecordValues,
          ...RecordTabQueryParams(route.queryParams)
        },
        ResourceRecordId: isNew ? '' : recordId,
        IsPinned: false
      });
      return;
    }

    if (route.params['viewId'] !== undefined) {
      // /resource/view/:viewId (saved views)
      const viewId = route.params['viewId'];

      // Queue tab request via TabService
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: `View - ${viewId}`,
        Configuration: {
          resourceType: 'MJ: User Views',
          viewId,
          recordId: viewId
        },
        ResourceRecordId: viewId,
        IsPinned: false
      });
      return;
    }

    if (route.url.length >= 3 && route.url[1].path === 'view' && route.url[2].path === 'dynamic') {
      // /resource/view/dynamic/:entityName
      const entityName = decodeURIComponent(route.params['entityName']);
      const extraFilter = route.queryParams['ExtraFilter'] || route.queryParams['extraFilter'];
      const rawAbv = route.queryParams['AlternateBaseView'] ?? route.queryParams['alternateBaseView'] ?? route.queryParams['abv'];
      const alternateBaseView = typeof rawAbv === 'string' ? rawAbv : (Array.isArray(rawAbv) ? rawAbv[0] : undefined);

      const filterSuffix = (extraFilter || alternateBaseView) ? ' (Filtered)' : '';

      // Queue tab request via TabService
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: `${entityName}${filterSuffix}`,
        Configuration: {
          resourceType: 'MJ: User Views',
          Entity: entityName,
          ExtraFilter: extraFilter,
          AlternateBaseView: alternateBaseView,
          isDynamic: true,
          recordId: 'dynamic'
        },
        ResourceRecordId: 'dynamic',
        IsPinned: false
      });
      return;
    }

    if (route.params['dashboardId'] !== undefined) {
      // /resource/dashboard/:dashboardId
      this.openDashboardRoute(SYSTEM_APP_ID, null, route.params['dashboardId'], md);
      return;
    }

    if (route.params['artifactId'] !== undefined) {
      // /resource/artifact/:artifactId
      const artifactId = route.params['artifactId'];

      // Queue tab request via TabService
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: `Artifact - ${artifactId}`,
        Configuration: {
          resourceType: 'Artifacts',
          artifactId,
          recordId: artifactId
        },
        ResourceRecordId: artifactId,
        IsPinned: false
      });
      return;
    }

    if (route.params['queryId'] !== undefined) {
      // /resource/query/:queryId
      const queryId = route.params['queryId'];

      // Queue tab request via TabService
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: `Query - ${queryId}`,
        Configuration: {
          resourceType: 'Queries',
          queryId,
          recordId: queryId
        },
        ResourceRecordId: queryId,
        IsPinned: false
      });
      return;
    }

    if (route.params['searchInput'] !== undefined) {
      const searchInput = decodeURIComponent(route.params['searchInput']);

      // Unified search route: always use SearchResultsResource
      // Pass Query for the ng-search service, and legacy SearchInput for backward compat
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: `Search: ${searchInput}`,
        Configuration: {
          resourceType: 'Custom',
          driverClass: 'SearchResultsResource',
          Query: searchInput,
          SearchInput: searchInput,
          recordId: `search-${searchInput}`
        },
        ResourceRecordId: `search-${searchInput}`,
        IsPinned: false
      });
      return;
    }

    LogError(`Unable to parse resource route parameters from URL: ${state.url}`);
  }

  /**
   * Opens a dashboard tab for direct `/app/:appName/dashboard/:dashboardId` and
   * `/resource/dashboard/:dashboardId` URLs after verifying any required authorization.
   */
  private openDashboardRoute(
    applicationId: string,
    appName: string | null,
    dashboardId: string,
    md: IMetadataProvider,
  ): void {
    if (!IsDashboardAuthorized(dashboardId, md)) {
      LogError(`User is not authorized to open dashboard ${dashboardId}`);
      this.sharedService?.CreateSimpleNotification("You don't have access to this area.", 'warning', 4000);
      return;
    }

    const configuration: Record<string, unknown> = {
      resourceType: 'Dashboards',
      dashboardId,
      recordId: dashboardId,
    };
    if (appName !== null) {
      configuration['appName'] = appName;
      configuration['appId'] = applicationId;
    }

    this.tabService.OpenTab({
      ApplicationId: applicationId,
      Title: `Dashboard - ${dashboardId}`,
      Configuration: configuration,
      ResourceRecordId: dashboardId,
      IsPinned: false,
    });
  }

  /**
   * Resolves an `/app/:appName/:navItemName` route, consulting moved nav items when renamed
   * and enforcing `MJ: Authorizations` before queueing a tab.
   */
  private resolveAppNavItemRoute(
    appName: string,
    navItemName: string,
    queryParams: ActivatedRouteSnapshot['queryParams'],
    md: IMetadataProvider,
    applications: IMetadataProvider['Applications'],
  ): void {
    const accessResult = this.appManager.CheckAppAccess(appName);
    if (accessResult.status !== 'accessible') {
      return;
    }

    const app = applications.find(a =>
      a.Path.trim().toLowerCase() === appName.trim().toLowerCase() ||
      a.Name.trim().toLowerCase() === appName.trim().toLowerCase()
    );
    if (!app) {
      LogError(`Application ${appName} not found in metadata`);
      return;
    }

    let navItems: Array<{
      Label?: string;
      ResourceType?: string;
      RecordID?: string;
      Route?: string;
      DriverClass?: string;
      AuthorizationName?: string;
      Configuration?: Record<string, unknown>;
    }> = [];
    if (app.DefaultNavItems) {
      try {
        navItems = JSON.parse(app.DefaultNavItems);
      } catch (e) {
        LogError(`Failed to parse DefaultNavItems for app ${appName}`);
        console.error(e);
        return;
      }
    }

    let targetApp = app;
    let targetAppName = app.Name;
    let movedQueryParams: Record<string, string> | undefined;
    let navItem = navItems.find(item =>
      item.Label?.trim().toLowerCase() === navItemName.trim().toLowerCase()
    );

    if (!navItem) {
      const incomingSection = typeof queryParams?.['section'] === 'string' ? queryParams['section'] : undefined;
      const moved = FindMovedNavItem(app.Name, navItemName, undefined, incomingSection);
      if (moved) {
        const movedApp = applications.find(a =>
          a.Name.trim().toLowerCase() === moved.ToApplication.trim().toLowerCase() ||
          a.Path.trim().toLowerCase() === moved.ToApplication.trim().toLowerCase()
        );
        if (movedApp && this.appManager.CheckAppAccess(movedApp.Name).status === 'accessible') {
          let movedNavItems: typeof navItems = [];
          if (movedApp.DefaultNavItems) {
            try {
              movedNavItems = JSON.parse(movedApp.DefaultNavItems);
            } catch {
              movedNavItems = [];
            }
          }
          const movedCandidate = movedNavItems.find(item =>
            item.Label?.trim().toLowerCase() === moved.ToNavItem.trim().toLowerCase()
          );
          if (movedCandidate) {
            targetApp = movedApp;
            targetAppName = movedApp.Name;
            navItem = movedCandidate;
            movedQueryParams = moved.ToQueryParams;
          }
        }
      }
    }

    if (!navItem) {
      LogError(`Nav item ${navItemName} not found in app ${appName}`);
      return;
    }

    if (!UserHasNavItemAuthorization(navItem.AuthorizationName, md)) {
      LogError(`User is not authorized to open nav item ${navItem.Label ?? navItemName} in app ${targetApp.Name}`);
      this.sharedService?.CreateSimpleNotification("You don't have access to this area.", 'warning', 4000);
      return;
    }

    if (!navItem.ResourceType) {
      LogError(`Nav item ${navItemName} has no ResourceType defined`);
      return;
    }

    const effectiveQueryParams = movedQueryParams
      ? { ...movedQueryParams, ...(queryParams || {}) }
      : queryParams;
    const config: Record<string, unknown> = {
      route: navItem.Route,
      resourceType: navItem.ResourceType,
      recordId: navItem.RecordID,
      appName: targetAppName,
      appId: targetApp.ID,
      navItemName: navItem.Label,
      ...(navItem.Configuration || {}),
      queryParams: effectiveQueryParams,
    };

    if (navItem.ResourceType === 'Custom' && navItem.DriverClass) {
      config['driverClass'] = navItem.DriverClass;
    }

    this.tabService.OpenTab({
      ApplicationId: targetApp.ID,
      Title: navItem.Label ?? navItemName,
      Configuration: config,
      IsPinned: false,
    });
  }

  /** @deprecated Use {@link Resolve}. */
  async resolve(route: ActivatedRouteSnapshot, state: RouterStateSnapshot): Promise<void> {
    return this.Resolve(route, state);
  }
}

const routes: Routes = [
  // OAuth callback route - must be FIRST as it handles redirects from OAuth providers
  // This route does NOT require AuthGuard because it's the callback from external OAuth
  // The component itself handles authentication when calling the exchange endpoint
  // NOTE: We use component directly instead of loadChildren because lazy loading
  // doesn't work correctly when the route is defined in a library (explorer-core)
  // rather than the main application.
  {
    path: 'oauth/callback',
    component: OAuthCallbackComponent,
    data: { standalonePage: true },
  },

  // Identity-claim redemption landing page — the target of claim emails'
  // /claims/redeem?id=..&token=.. links (IdentityClaimEngineServer.sendClaimEmail).
  // Same posture as the OAuth callback: no AuthGuard (the component waits for session
  // restoration itself and tells an unauthenticated visitor to sign in first), and a
  // direct component rather than a lazy route for the same library-routing reason.
  {
    path: 'claims/redeem',
    component: ClaimRedeemComponent
  },

  // Excel add-in sign-in window — opened by the add-in pane in an Office dialog with its one-time
  // public key and state (office/connect?pk=..&state=..). Same posture as the claim page: no
  // AuthGuard (the component waits for the session and offers sign-in itself), and a direct
  // component for the same library-routing reason.
  {
    path: OFFICE_CONNECT_ROUTE_PATH,
    component: OfficeConnectComponent,
    data: { standalonePage: true },
  },

  // External guest artifact share route (NW-1) — standalone route activated via Magic Link
  // `#token=<jwt>` redemption redirect; resolves the Frozen snapshot via ResolveGuestArtifactSnapshot.
  {
    path: 'guest/artifact',
    component: PublicArtifactGuestComponent,
    data: { standalonePage: true },
  },

  // External guest meeting routes — standalone routes accessible without full Explorer auth chrome.
  {
    path: 'meet/:code',
    component: PublicMeetingGuestComponent,
    data: { standalonePage: true },
  },
  {
    path: 'guest/meet',
    component: PublicMeetingGuestComponent,
    data: { standalonePage: true },
  },

  // Public & Team Booking Links — standalone unauthenticated routes (`/book/:profileSlug/:eventSlug`,
  // `/book/manage/:token`). `book/manage/:token` MUST precede `book/:profileSlug/:eventSlug` so
  // `manage` is never parsed as a profile slug. Works identically for anonymous and signed-in users.
  {
    path: 'book/manage/:token',
    component: PublicBookingGuestComponent,
    data: { standalonePage: true, skipExplorerAuthInit: true },
  },
  {
    path: 'book/:profileSlug/:eventSlug',
    component: PublicBookingGuestComponent,
    data: { standalonePage: true, skipExplorerAuthInit: true },
  },
  {
    path: 'book',
    component: PublicBookingGuestComponent,
    data: { standalonePage: true, skipExplorerAuthInit: true },
  },

  // App-scoped resource routes (new pattern)
  // These must come BEFORE app/:appName/:navItemName to be matched first
  {
    path: 'app/:appName/view/dynamic/:param2',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
    data: { resourceType: 'view' }
  },
  {
    path: 'app/:appName/record/:param1/:param2',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
    data: { resourceType: 'record' }
  },
  {
    path: 'app/:appName/:resourceType/:param1',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  // A link to Data Explorer's Dashboards page opens the Library of the Dashboards app, with the link's query params,
  // when Data Explorer no longer has that nav item and the user has the Dashboards app (NavigationService applies
  // the same rule to pins and saved tabs)
  DATA_EXPLORER_DASHBOARDS_ROUTE,
  CHAT_TASKS_ROUTE,
  CHAT_COLLECTIONS_ROUTE,
  MOVED_NAV_ITEM_REDIRECT_ROUTE,
  // App navigation routes
  {
    path: 'app/:appName/:navItemName',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  RETIRED_APP_REDIRECT_ROUTE,
  {
    path: 'app/:appName',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  // Legacy resource routes (kept for backward compatibility, will redirect in future)
  {
    path: 'resource/record/:entityName/:recordId',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/view/dynamic/:entityName',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/view/:viewId',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/dashboard/:dashboardId',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/artifact/:artifactId',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/query/:queryId',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  },
  {
    path: 'resource/search/:searchInput',
    resolve: { data: ResourceResolver },
    canActivate: [AuthGuard, AppLockGuard],
    component: SingleRecordComponent,
  }
];

interface DetachedRouteHandleExt extends DetachedRouteHandle {
  componentRef: ComponentRef<any>;
}

@NgModule({
  imports: [RouterModule.forRoot(routes, { onSameUrlNavigation: 'reload' })],
  exports: [RouterModule],
})
export class AppRoutingModule {
  // NOTE - in MJ Explorer 3.0 and beyond we do NOT use Explorer Navigation Items anymore and
  // this allows us to remove the dyanmic route stuff entirely here. The NEW paradigm is 
  // everything beyond resource navigation is an app and apps have the ability to define 
  // nav items which is a superset of functionality compared to the old Explorer Nav Items.
}