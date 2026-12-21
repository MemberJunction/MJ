import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { IndexByUUID, MJGlobal, MJEventType, UUIDsEqual } from '@memberjunction/global';
import { Metadata, ApplicationInfo, LogError, LogStatus, StartupManager, IMetadataProvider, PermissionConstrainedError } from '@memberjunction/core';
import { ApplicationSettingEngine, InstanceConfigEngine, MJUserApplicationEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { BaseApplication } from './base-application';
import {
  APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING,
  APPLICATION_LANDING_HOSTNAMES_SETTING,
  BestLandingHostnameMatch,
  HostnameMatchKind,
  ParseLandingHostnameOverrideWorkspace,
  ParseLandingHostnamePatterns,
} from './landing-hostnames';

/** Result of an explicit `LandingHostnames` match for bare-root landing resolution. */
export interface HostnameLandingMatch {
  App: BaseApplication;
  MatchKind: HostnameMatchKind;
  OverrideWorkspace: boolean;
}

/** Stable `MJ: Applications.ID` of the Notetaker Explorer application. */
export const NOTETAKER_APPLICATION_ID = '45869FB3-9BB8-475A-803B-E9F4510CF150';

/** `MJ: Instance Configurations` key controlling org-wide Notetaker application visibility. */
export const NOTETAKER_ENABLED_CONFIG_KEY = 'Notetaker.Enabled';

/** Stable `MJ: Applications.ID` of the Meet Explorer application. */
export const MEET_APPLICATION_ID = '4FBD1C76-BE86-448D-815F-42100DCEC010';

/**
 * Represents a user's application configuration including visibility and order
 */
export interface UserAppConfig {
  app: BaseApplication;
  userAppId: string;
  sequence: number;
  isActive: boolean;
}

/**
 * Manages application instances and active application state.
 *
 * Loads applications filtered by the user's UserApplication records.
 * If user has no UserApplication records, auto-creates them from DefaultForNewUser apps.
 * Orders applications by UserApplication.Sequence.
 */
@Injectable({
  providedIn: 'root'
})
export class ApplicationManager {
  private static _recoveryAttempted = false;
  private applications$ = new BehaviorSubject<BaseApplication[]>([]);
  private allApplications$ = new BehaviorSubject<BaseApplication[]>([]);
  private rawActiveApplications: BaseApplication[] = [];
  private userAppConfigs$ = new BehaviorSubject<UserAppConfig[]>([]);
  private activeApp$ = new BehaviorSubject<BaseApplication | null>(null);
  private loading$ = new BehaviorSubject<boolean>(false);
  private initialized = false;

  /** Resolves when loadApplications() has completed successfully */
  private _readyResolve!: () => void;
  private _readyPromise = new Promise<void>(resolve => { this._readyResolve = resolve; });

  /**
   * Returns a promise that resolves when applications have been loaded and the manager is ready.
   * Safe to call multiple times — returns the same promise.
   */
  WhenReady(): Promise<void> {
    return this._readyPromise;
  }

  /**
   * Observable of user's active applications (filtered and ordered by UserApplication)
   */
  get Applications(): Observable<BaseApplication[]> {
    return this.applications$.asObservable();
  }

  /**
   * Observable of ALL applications in the system (unfiltered)
   */
  get AllApplications(): Observable<BaseApplication[]> {
    return this.allApplications$.asObservable();
  }

  /**
   * Observable of user's application configurations (includes sequence, isActive)
   */
  get UserAppConfigs(): Observable<UserAppConfig[]> {
    return this.userAppConfigs$.asObservable();
  }

  /**
   * Observable of the currently active application
   */
  get ActiveApp(): Observable<BaseApplication | null> {
    return this.activeApp$.asObservable();
  }

  /**
   * Observable of loading state
   */
  get Loading(): Observable<boolean> {
    return this.loading$.asObservable();
  }

  /**
   * Get user's active applications synchronously (filtered and ordered)
   */
  GetAllApps(): BaseApplication[] {
    return this.applications$.value;
  }

  /**
   * Get ALL applications synchronously (unfiltered)
   */
  GetAllSystemApps(): BaseApplication[] {
    return this.allApplications$.value;
  }

  /**
   * Get all applications the current user's roles grant access to.
   * Filters out apps where ApplicationRole records exist but the user's roles lack CanAccess.
   */
  GetAuthorizedSystemApps(): BaseApplication[] {
    const engine = UserInfoEngine.Instance;
    return this.allApplications$.value.filter(app => engine.UserHasApplicationAccess(app.ID));
  }

  /**
   * Get user's application configurations synchronously
   */
  GetUserAppConfigs(): UserAppConfig[] {
    return this.userAppConfigs$.value;
  }

  /**
   * Get active application synchronously
   */
  GetActiveApp(): BaseApplication | null {
    return this.activeApp$.value;
  }

  /**
   * Optional explicit metadata provider. When set, all provider lookups
   * use this instead of falling back to `Metadata.Provider`. This is the
   * threading point for multi-provider Angular apps — the shell calls
   * `setProvider(this.ProviderToUse)` after the manager is acquired from DI.
   */
  private _provider: IMetadataProvider | null = null;

  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  constructor() {
    this.Initialize();
  }

  /**
   * Initialize the application manager by subscribing to the LoggedIn event.
   * Applications are loaded when the event fires, ensuring metadata is ready.
   * Also subscribes to UserInfoEngine data changes to auto-sync when user apps change.
   */
  Initialize(): void {
    if (this.initialized) {
      return;
    }

    // Subscribe with replay (true) to catch the event even if it already fired
    MJGlobal.Instance.GetEventListener(true).subscribe(async (event) => {
      if (event.event === MJEventType.LoggedIn) {
        await StartupManager.Instance.Startup() // make sure this is done
        // Fire-and-forget from an event callback: loadApplications() already logs its failure
        // and resolves WhenReady() waiters before rethrowing (for callers that await it), so
        // the rethrow has nobody to land on here — catch it rather than leave an unhandled
        // rejection on the page.
        this.loadApplications().catch(() => { /* logged inside loadApplications */ });
        this.subscribeToEngineChanges();
      }
    });
  }

  /**
   * Subscribe to UserInfoEngine data changes to automatically sync our observables
   * when UserApplication records are modified.
   *
   * Match on EntityName (the stable public identifier) rather than PropertyName —
   * PropertyName is the engine's internal backing-field name (e.g. `_UserApplications`
   * with an underscore prefix), which is an implementation detail that has bitten
   * consumers before. EntityName is the documented contract on every config and
   * never changes shape.
   */
  private subscribeToEngineChanges(): void {
    const engine = UserInfoEngine.Instance;
    engine.DataChange$.subscribe(event => {
      // When UserApplications data changes in the engine, sync our observables
      if (event.config.EntityName?.trim().toLowerCase() === 'mj: user applications') {
        this.syncFromEngine();
      }
    });

    const instanceConfigEngine = this.resolveInstanceConfigEngine();
    if (instanceConfigEngine?.DataChange$ && typeof instanceConfigEngine.DataChange$.subscribe === 'function') {
      instanceConfigEngine.DataChange$.subscribe(event => {
        if (event.config.EntityName?.trim().toLowerCase() === 'mj: instance configurations') {
          this.ApplyInstanceConfiguration();
        }
      });
    }
  }

  /**
   * Re-applies organization-level `MJ: Instance Configurations` app visibility flags
   * (such as `Notetaker.Enabled`). Called by `ShellComponent` after `InstanceConfigEngine.Config()`
   * resolves and automatically whenever instance configurations change.
   */
  public ApplyInstanceConfiguration(): void {
    const filteredAllApps = this.filterOrgEnabledApplications(this.rawActiveApplications);
    this.allApplications$.next(filteredAllApps);

    const active = this.activeApp$.value;
    if (active && !this.isApplicationEnabledByOrg(active.ID)) {
      this.activeApp$.next(null);
    }

    const engine = UserInfoEngine.Instance;
    if (engine.IsPermissionConstrained) {
      const sessionApps = this.permissionConstrainedSessionApps(filteredAllApps);
      this.userAppConfigs$.next([]);
      this.applications$.next(sessionApps);
      return;
    }

    if (this.initialized || this.applications$.value.length > 0 || this.userAppConfigs$.value.length > 0) {
      this.syncFromEngine();
    }
  }

  private resolveInstanceConfigEngine(): InstanceConfigEngine | null {
    try {
      if (typeof InstanceConfigEngine === 'undefined' || !InstanceConfigEngine) {
        return null;
      }
      if (this._provider && typeof InstanceConfigEngine.GetProviderInstance === 'function') {
        return InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(
          this._provider,
          InstanceConfigEngine
        ) as InstanceConfigEngine;
      }
      return InstanceConfigEngine.Instance ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The `ApplicationSettingEngine` for this manager's provider: the provider-scoped instance
   * when the shell threaded one in, otherwise the global singleton.
   */
  private resolveApplicationSettingEngine(): ApplicationSettingEngine {
    if (this._provider) {
      return ApplicationSettingEngine.GetProviderInstance<ApplicationSettingEngine>(
        this._provider,
        ApplicationSettingEngine
      ) as ApplicationSettingEngine;
    }
    return ApplicationSettingEngine.Instance;
  }

  /**
   * Loads `MJ: Application Settings` so the synchronous {@link GetDefaultLandingApp} reads a
   * cache that is known to be populated. Normally a cache hit (the engine registers for
   * startup); it matters when the manager's provider has its own, not-yet-configured instance.
   * A failure only disables hostname landing, so it is logged and never blocks app loading.
   */
  private async loadApplicationSettings(): Promise<void> {
    try {
      const provider = this.Provider;
      await this.resolveApplicationSettingEngine().Config(false, provider.CurrentUser, provider);
    } catch (error) {
      LogError(
        'ApplicationManager: failed to load application settings; hostname-based landing is unavailable:',
        undefined,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  private isApplicationEnabledByOrg(appId: string): boolean {
    if (!UUIDsEqual(appId, NOTETAKER_APPLICATION_ID)) {
      return true;
    }
    const engine = this.resolveInstanceConfigEngine();
    if (!engine || typeof engine.GetBoolean !== 'function') {
      return true;
    }
    return engine.GetBoolean(NOTETAKER_ENABLED_CONFIG_KEY, true);
  }

  private filterOrgEnabledApplications(apps: readonly BaseApplication[]): BaseApplication[] {
    return apps.filter(app => this.isApplicationEnabledByOrg(app.ID));
  }

  /**
   * Sync our BehaviorSubjects with the current data from UserInfoEngine.
   * Called when the engine emits a data change event for UserApplications.
   */
  private syncFromEngine(): void {
    const allApps = this.allApplications$.value;
    const engine = UserInfoEngine.Instance;
    if (engine.IsPermissionConstrained) return; // No data available — nothing to sync
    const userApps = engine.UserApplications;

    // Build a map for quick lookup (UUID case-insensitive)
    const appMap = IndexByUUID(allApps);

    // Build user's filtered and ordered app list
    const userAppConfigs: UserAppConfig[] = [];
    const activeApps: BaseApplication[] = [];

    for (const userApp of userApps) {
      const app = appMap.Get(userApp.ApplicationID);
      if (app && userApp.IsActive && engine.UserHasApplicationAccess(userApp.ApplicationID)) {
        userAppConfigs.push({
          app,
          userAppId: userApp.ID,
          sequence: userApp.Sequence,
          isActive: userApp.IsActive
        });
        activeApps.push(app);
      }
    }

    this.userAppConfigs$.next(userAppConfigs);
    this.applications$.next(activeApps);
  }

  /**
   * Reload the user's application configuration.
   * Call this after changes to UserApplication records to refresh the app list.
   *
   * Reads engine.UserApplications and rebuilds our derived observables. The engine's
   * own event-driven refresh (via subscribeToEngineChanges + the UserApplications
   * config's short DebounceTime) keeps the underlying data fresh — we no longer need
   * a synchronous force-refresh here, which previously triggered NG0100 in callers
   * with `@if`/`@for` bindings whose values mutate during their save loop.
   */
  async ReloadUserApplications(): Promise<void> {
    this.loading$.next(true);

    try {
      await this.loadUserApplicationConfig();
    } finally {
      this.loading$.next(false);
    }
  }

  /**
   * Load applications from metadata, filtered and ordered by user's UserApplication records.
   * If user has no UserApplication records, auto-creates them from DefaultForNewUser apps.
   */
  private async loadApplications(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.loading$.next(true);

    try {
      const md = this.Provider;
      const appInfoList: ApplicationInfo[] = md.Applications;

      // First, create BaseApplication instances for ALL apps
      const allApps: BaseApplication[] = [];

      for (const appInfo of appInfoList) {
        // Only create instances for Active applications
        if (appInfo.Status !== 'Active') {
          continue;
        }

        const args = {
          ID: appInfo.ID,
          Name: appInfo.Name,
          Description: appInfo.Description || '',
          Icon: appInfo.Icon || '',
          Color: appInfo.Color,
          DefaultNavItems: appInfo.DefaultNavItems,
          ClassName: appInfo.ClassName,
          DefaultSequence: appInfo.DefaultSequence,
          Status: appInfo.Status,
          NavigationStyle: appInfo.NavigationStyle,
          TopNavLocation: appInfo.TopNavLocation,
          HideNavBarIconWhenActive: appInfo.HideNavBarIconWhenActive,
          Path: appInfo.Path || '',
          AutoUpdatePath: appInfo.AutoUpdatePath
        };

        let app: BaseApplication | null;
        if (appInfo.ClassName && appInfo.ClassName.trim().length > 0) {
          app = await MJGlobal.Instance.ClassFactory.CreateInstanceAsync<BaseApplication>(
            BaseApplication,
            appInfo.ClassName,
            args
          );
        }
        else {
          // no class provided in app definition.
          app = new BaseApplication(args)
        }

        if (app) {
          // should always get here unless failure to load registered sub-class but CreateInstance has
          // fallback to base class anyway so should always get here
          if (this._provider) {
            app.Provider = this._provider;
          }
          allApps.push(app);
        }
      }

      this.rawActiveApplications = allApps;
      this.allApplications$.next(this.filterOrgEnabledApplications(allApps));

      // Load and apply user's app configuration
      await this.loadUserApplicationConfig();

      // Recovery check: if no active apps but metadata has Active applications,
      // the engine may have failed to load UserApplications (e.g., cache corruption).
      // Attempt one recovery by force-refreshing UserInfoEngine before giving up.
      const activeApps = this.applications$.value;
      const hasMetadataApps = md.Applications.some(a => a.Status === 'Active');
      // A permission-constrained session (e.g. an external magic-link user holding only
      // 'Magic Link Baseline' plus a granted role) has zero user apps BY DESIGN — that is
      // not cache corruption, and a forced engine refresh cannot grant read access. Without
      // this guard the recovery log below read UserApplications, which throws
      // PermissionConstrainedError, and loadApplications() rejected unhandled at every boot.
      if (activeApps.length === 0 && hasMetadataApps && !ApplicationManager._recoveryAttempted
          && !UserInfoEngine.Instance.IsPermissionConstrained) {
        ApplicationManager._recoveryAttempted = true;
        const activeAppCount = md.Applications.filter(a => a.Status === 'Active').length;
        const engineHealthy = UserInfoEngine.Instance.AllPropertiesLoadedSuccessfully;
        const userAppCount = UserInfoEngine.Instance.UserApplications?.length ?? 0;
        LogStatus(
          `ApplicationManager: Recovery triggered — ` +
          `activeApps=0, metadataActiveApps=${activeAppCount}, ` +
          `engineHealthy=${engineHealthy}, userAppRecords=${userAppCount}`
        );
        await this.attemptRecovery();
      }

      // Before waiters are released: GetDefaultLandingApp() reads these settings synchronously.
      await this.loadApplicationSettings();

      this.initialized = true;
      this._readyResolve();

    } catch (error) {
      // Resolve even on failure so waiters don't hang forever — they'll see initialized=false
      this._readyResolve();
      LogError('Failed to load applications:', undefined, error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.loading$.next(false);
    }
  }

  /**
   * Load user's UserApplication records and update the filtered/ordered app list.
   * This can be called to refresh after configuration changes.
   */
  private async loadUserApplicationConfig(): Promise<void> {
    const md = this.Provider;
    const allApps = this.allApplications$.value;

    // Build a map for quick lookup (UUID case-insensitive)
    const appMap = IndexByUUID(allApps);

    // Load user's UserApplication records using UserInfoEngine for caching
    const engine = UserInfoEngine.Instance;

    // If the engine can't read user application data, skip the self-healing path —
    // a permission-denied user is NOT the same as a new user with no records.
    if (engine.IsPermissionConstrained) {
      const sessionApps = this.permissionConstrainedSessionApps(allApps);
      LogStatus(`${this.constructor.name}: UserInfoEngine is permission-constrained, skipping application config load; ${sessionApps.length} default app(s) offered for this session`);
      this.userAppConfigs$.next([]);
      this.applications$.next(sessionApps);
      return;
    }

    let userApps: MJUserApplicationEntity[] = engine.UserApplications;

    // Self-healing: If user has no UserApplication records, create from DefaultForNewUser apps
    if (userApps.length === 0) {
      LogStatus(`User ${md.CurrentUser.Name} has no UserApplication records, creating from DefaultForNewUser apps`);
      userApps = await this.createDefaultUserApplications();
    }

    // Build user's filtered and ordered app list
    const userAppConfigs: UserAppConfig[] = [];
    const activeApps: BaseApplication[] = [];

    for (const userApp of userApps) {
      const app = appMap.Get(userApp.ApplicationID);
      if (app && userApp.IsActive && engine.UserHasApplicationAccess(userApp.ApplicationID)) {
        userAppConfigs.push({
          app,
          userAppId: userApp.ID,
          sequence: userApp.Sequence,
          isActive: userApp.IsActive
        });
        activeApps.push(app);
      }
    }

    this.userAppConfigs$.next(userAppConfigs);
    this.applications$.next(activeApps);
  }

  /**
   * The apps a permission-constrained session (e.g. an external magic-link user) is offered when it
   * cannot read its own `MJ: User Applications` rows: what a brand-new user would get —
   * DefaultForNewUser apps the user may access, in DefaultSequence order — but held in memory
   * only, never saved as records. When the session cannot read application roles either, access
   * cannot be judged (an unreadable role list reads as "open to everyone"), so nothing is offered;
   * an app-locked session still reaches its scoped app through {@link AdoptSessionApplication}.
   */
  private permissionConstrainedSessionApps(allApps: readonly BaseApplication[]): BaseApplication[] {
    const engine = UserInfoEngine.Instance;
    if (engine.IsPropertyPermissionConstrained('_applicationRoles')) {
      return [];
    }
    const defaults = this.Provider.Applications
      .filter(a => a.DefaultForNewUser && a.Status === 'Active' && engine.UserHasApplicationAccess(a.ID))
      .sort((a, b) => (a.DefaultSequence ?? 100) - (b.DefaultSequence ?? 100));
    const appsByID = IndexByUUID(allApps);
    return defaults
      .map(info => appsByID.Get(info.ID))
      .filter((app): app is BaseApplication => !!app);
  }

  /**
   * Makes an application the SESSION is scoped to available in {@link Applications} when the
   * user's own app list does not include it — an app-locked session (a magic-link invite scoped
   * to one app) whose user cannot read, or has no, `MJ: User Applications` rows. In memory only:
   * no record is created. The scope comes from the server-signed session, and the server still
   * enforces every entity permission inside the app.
   *
   * @param appId - the application the session is restricted to
   * @returns true when the app was added (so {@link Applications} re-emits); false when it was
   *   already available or is not an active application at all
   */
  AdoptSessionApplication(appId: string): boolean {
    if (!appId || !this.isApplicationEnabledByOrg(appId) || this.GetAppById(appId)) {
      return false;
    }
    const app = this.allApplications$.value.find(a => UUIDsEqual(a.ID, appId));
    if (!app) {
      return false;
    }
    this.applications$.next([...this.applications$.value, app]);
    return true;
  }

  /**
   * Creates UserApplication records for apps with DefaultForNewUser=true and Status='Active'.
   * Called when a user has no existing UserApplication records (self-healing).
   * Delegates to UserInfoEngine for the actual creation.
   */
  private async createDefaultUserApplications(): Promise<MJUserApplicationEntity[]> {
    const engine = UserInfoEngine.Instance;
    return await engine.CreateDefaultApplications();
  }

  /**
   * One-shot recovery attempt when the initial load produces zero apps despite
   * Active applications existing in metadata. Force-refreshes UserInfoEngine
   * to bypass any corrupted cache, then re-runs the user app configuration
   * (which includes the self-healing path for new users).
   */
  private async attemptRecovery(): Promise<void> {
    try {
      const engine = UserInfoEngine.Instance;
      await engine.Config(true);
      await this.loadUserApplicationConfig();

      const recoveredCount = this.applications$.value.length;
      const engineHealthy = engine.AllPropertiesLoadedSuccessfully;
      if (recoveredCount > 0) {
        LogStatus(`ApplicationManager: Recovery succeeded — ${recoveredCount} apps loaded, engineHealthy=${engineHealthy}`);
      } else {
        LogError(`ApplicationManager: Recovery completed but still 0 apps — engineHealthy=${engineHealthy}`);
      }
    } catch (error) {
      LogError('ApplicationManager: Recovery attempt failed:', undefined, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Set the active application by ID
   */
  async SetActiveApp(appId: string): Promise<void> {
    const currentApp = this.activeApp$.value;
    const newApp = this.applications$.value.find(a => UUIDsEqual(a.ID, appId));

    if (!newApp) {
      return;
    }

    if (UUIDsEqual(currentApp?.ID, appId)) {
      return; // Already active
    }

    // Deactivate current app
    if (currentApp) {
      await currentApp.OnDeactivate();
    }

    // Activate new app
    await newApp.OnActivate();
    this.activeApp$.next(newApp);
  }

  /**
   * Get application by ID
   */
  GetAppById(appId: string): BaseApplication | undefined {
    return this.applications$.value.find(a => UUIDsEqual(a.ID, appId));
  }

  /**
   * Returns the active, access-granted application that explicitly matched `hostname`
   * (or `window.location.hostname` when omitted) via an app-scoped `LandingHostnames` setting,
   * along with whether that app should override saved workspace tabs on bare-root (`/`) visits.
   * Returns `null` when no application matches the hostname or settings cannot be read.
   */
  GetHostnameLandingMatch(hostname?: string): HostnameLandingMatch | null {
    const apps = this.applications$.value;
    if (apps.length === 0) {
      return null;
    }
    const defaultSequence = (app: BaseApplication): number => (Number.isFinite(app.DefaultSequence) ? app.DefaultSequence : 100);
    const effectiveHostname = hostname ?? (typeof window !== 'undefined' ? window.location?.hostname ?? '' : '');
    if (!effectiveHostname) {
      return null;
    }
    return this.findHostnameLandingMatch(apps, effectiveHostname, defaultSequence);
  }

  /**
   * The app a fresh session should land on when the URL names no app and there is no
   * workspace state to restore.
   *
   * Resolution order:
   * 1. Hostname match: if any of the user's active, access-granted applications declares
   *    an app-scoped `MJ: Application Settings` row named `LandingHostnames` matching
   *    the current hostname (or `hostname` override), prefer an exact match over a
   *    `*.` wildcard match, breaking ties by lowest `DefaultSequence`.
   * 2. Declared default: otherwise, the application with the lowest
   *    `Application.DefaultSequence` (Home ships at -1; everything else defaults to 100).
   *    Ties keep the earlier app in the user's Sequence-ordered list — deterministic either way.
   *
   * Deliberately independent of `UserApplication.Sequence`: that value is a user-owned
   * DISPLAY preference for the app switcher, and reordering the switcher must never
   * change where a session lands.
   */
  GetDefaultLandingApp(hostname?: string): BaseApplication | null {
    const apps = this.applications$.value;
    if (apps.length === 0) {
      return null;
    }
    // Mirror UserInfoEngine.applicationDefaultSequence's missing-value guard (?? 100):
    // the constructor's Object.assign can overwrite the class default with undefined,
    // and a NaN comparison would make this reduce silently order-dependent.
    const defaultSequence = (app: BaseApplication): number => (Number.isFinite(app.DefaultSequence) ? app.DefaultSequence : 100);

    const hostnameMatch = this.GetHostnameLandingMatch(hostname);
    if (hostnameMatch) {
      return hostnameMatch.App;
    }

    return apps.reduce((best, app) => (defaultSequence(app) < defaultSequence(best) ? app : best));
  }

  private findHostnameLandingMatch(
    apps: readonly BaseApplication[],
    hostname: string,
    defaultSequence: (app: BaseApplication) => number
  ): HostnameLandingMatch | null {
    // Hostname landing is an optional refinement: a session that may not read application
    // settings (or a failed read) falls back to the declared-default app instead of
    // breaking landing altogether.
    try {
      return this.pickHostnameLandingMatch(apps, hostname, defaultSequence);
    } catch (error) {
      if (!(error instanceof PermissionConstrainedError)) {
        LogError(
          'ApplicationManager: failed to read application settings for hostname-based landing:',
          undefined,
          error instanceof Error ? error.message : String(error)
        );
      }
      return null;
    }
  }

  private pickHostnameLandingMatch(
    apps: readonly BaseApplication[],
    hostname: string,
    defaultSequence: (app: BaseApplication) => number
  ): HostnameLandingMatch | null {
    const engine = this.resolveApplicationSettingEngine();
    let bestApp: BaseApplication | null = null;
    let bestKind: HostnameMatchKind | null = null;
    let bestOverrideWorkspace = true;

    for (const app of apps) {
      if (!app.ID) {
        continue;
      }
      // Throws PermissionConstrainedError when the session may not read application settings.
      const appSettings = engine.GetAllForApplication(app.ID);
      const setting = appSettings.find((s) => s.Name === APPLICATION_LANDING_HOSTNAMES_SETTING);
      if (!setting?.Value) {
        continue;
      }

      const matchKind = BestLandingHostnameMatch(hostname, ParseLandingHostnamePatterns(setting.Value));
      if (!matchKind) {
        continue;
      }

      const overrideSetting = appSettings.find((s) => s.Name === APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING);
      const overrideWorkspace = ParseLandingHostnameOverrideWorkspace(overrideSetting?.Value);

      if (!bestApp || !bestKind) {
        bestApp = app;
        bestKind = matchKind;
        bestOverrideWorkspace = overrideWorkspace;
        continue;
      }

      if (matchKind === 'exact' && bestKind === 'wildcard') {
        bestApp = app;
        bestKind = matchKind;
        bestOverrideWorkspace = overrideWorkspace;
      } else if (matchKind === bestKind && defaultSequence(app) < defaultSequence(bestApp)) {
        bestApp = app;
        bestOverrideWorkspace = overrideWorkspace;
      }
    }

    return bestApp && bestKind
      ? { App: bestApp, MatchKind: bestKind, OverrideWorkspace: bestOverrideWorkspace }
      : null;
  }

  /**
   * Canonical `/app/:slug` URL for an application. Uses the app's `Path`
   * (what {@link GetAppByPath} matches on), falling back to `Name`, and
   * url-encodes the segment. This is the single source of truth for app URLs —
   * never hand-roll a slug from `Name` (e.g. spaces→hyphens), because a custom
   * `Path` would then diverge from the URL and `GetAppByPath` would fail to
   * resolve it (broken navigation / redirect loops).
   */
  GetAppUrl(app: BaseApplication): string {
    return `/app/${encodeURIComponent(app.Path || app.Name)}`;
  }

  /**
   * Get application by name
   */
  GetAppByName(name: string): BaseApplication | undefined {
    return this.applications$.value.find(a => a.Name === name);
  }

  /**
   * Get application by URL path slug.
   * Matches case-insensitively against the app's Path property.
   * Falls back to Name match if Path is not found (for backwards compatibility).
   */
  GetAppByPath(path: string): BaseApplication | undefined {
    const normalizedPath = path.trim().toLowerCase();

    // First try exact path match
    const pathMatch = this.applications$.value.find(a =>
      a.Path?.toLowerCase() === normalizedPath
    );

    if (pathMatch) {
      return pathMatch;
    }

    // Fallback: try matching by name (for backwards compatibility with old URLs)
    return this.applications$.value.find(a =>
      a.Name.trim().toLowerCase() === normalizedPath
    );
  }

  /**
   * Get applications that should appear in the Nav Bar (NavigationStyle = 'Nav Bar' or 'Both')
   * filtered by TopNavLocation.
   */
  GetNavBarApps(location: 'Left of App Switcher' | 'Left of User Menu'): BaseApplication[] {
    return this.applications$.value.filter(app =>
      (app.NavigationStyle === 'Nav Bar' || app.NavigationStyle === 'Both') &&
      app.TopNavLocation === location
    );
  }

  /**
   * Get applications that should appear in the App Switcher (NavigationStyle = 'App Switcher' or 'Both')
   */
  GetAppSwitcherApps(): BaseApplication[] {
    return this.applications$.value.filter(app =>
      app.NavigationStyle === 'App Switcher' || app.NavigationStyle === 'Both'
    );
  }

  /**
   * Check if an app exists in the system by path or name (case-insensitive).
   * Returns the app from allApplications$ if found, regardless of user access.
   */
  GetSystemAppByPath(path: string): BaseApplication | undefined {
    const normalizedPath = path.trim().toLowerCase();

    // First try exact path match
    const pathMatch = this.allApplications$.value.find(a =>
      a.Path?.toLowerCase() === normalizedPath
    );

    if (pathMatch) {
      return pathMatch;
    }

    // Fallback: try matching by name
    return this.allApplications$.value.find(a =>
      a.Name.trim().toLowerCase() === normalizedPath
    );
  }

  /**
   * Check if a system app is inactive (Status !== 'Active').
   * Delegates to UserInfoEngine for the metadata lookup.
   */
  IsAppInactive(path: string): boolean {
    const engine = UserInfoEngine.Instance;
    const appInfo = engine.FindApplicationByPathOrName(path);
    return appInfo != null && engine.IsApplicationInactive(appInfo.ID);
  }

  /**
   * Determine why a user cannot access an app by its URL path.
   * Uses UserInfoEngine for core access checking logic.
   * Returns detailed access information for error handling.
   */
  CheckAppAccess(path: string): AppAccessResult {
    const engine = UserInfoEngine.Instance;

    // Step 1: Check if app exists in metadata at all
    const appInfo = engine.FindApplicationByPathOrName(path);

    if (!appInfo) {
      return {
        status: 'not_found',
        message: `The application "${path}" does not exist.`,
        appName: path
      };
    }

    // Step 2: Check if app is inactive or disabled by org instance configuration
    if (engine.IsApplicationInactive(appInfo.ID)) {
      return {
        status: 'inactive',
        message: `The application "${appInfo.Name}" is currently inactive.`,
        appName: appInfo.Name,
        appId: appInfo.ID
      };
    }

    if (!this.isApplicationEnabledByOrg(appInfo.ID)) {
      return {
        status: 'disabled',
        message: `The application "${appInfo.Name}" is disabled for this organization.`,
        appName: appInfo.Name,
        appId: appInfo.ID,
        canInstall: false
      };
    }

    // Step 3: Check user's access status via engine
    const accessStatus = engine.CheckUserApplicationAccess(appInfo.ID);

    switch (accessStatus) {
      case 'installed_active': {
        // User has access - find the BaseApplication instance
        const baseApp = this.applications$.value.find(a => UUIDsEqual(a.ID, appInfo.ID));
        return {
          status: 'accessible',
          message: 'User has access to this app',
          appName: appInfo.Name,
          appId: appInfo.ID,
          app: baseApp
        };
      }

      case 'not_authorized':
        return {
          status: 'not_authorized',
          message: `You do not have the required role to access "${appInfo.Name}".`,
          appName: appInfo.Name,
          appId: appInfo.ID,
          canInstall: false
        };

      case 'installed_inactive':
        return {
          status: 'disabled',
          message: `You have disabled "${appInfo.Name}" in your app configuration.`,
          appName: appInfo.Name,
          appId: appInfo.ID,
          canInstall: true
        };

      case 'not_installed':
      default:
        return {
          status: 'not_installed',
          message: `You don't have "${appInfo.Name}" installed.`,
          appName: appInfo.Name,
          appId: appInfo.ID,
          canInstall: true
        };
    }
  }

  /**
   * Install an application for the current user by creating a UserApplication record.
   * Delegates to UserInfoEngine for the actual installation.
   * Returns the newly created UserApplication entity.
   */
  async InstallAppForUser(appId: string): Promise<MJUserApplicationEntity | null> {
    const engine = UserInfoEngine.Instance;
    // The engine will emit DataChange$ after the entity save triggers a refresh,
    // which our subscribeToEngineChanges() handler will pick up and call syncFromEngine()
    return await engine.InstallApplication(appId);
  }

  /**
   * Enable an existing but disabled UserApplication record.
   * Delegates to UserInfoEngine for the actual enabling.
   * Sync happens automatically via DataChange$ subscription.
   */
  async EnableAppForUser(appId: string): Promise<boolean> {
    const engine = UserInfoEngine.Instance;
    // The engine will emit DataChange$ after the entity save triggers a refresh
    return await engine.EnableApplication(appId);
  }

  /**
   * Disable an application for the current user.
   * Delegates to UserInfoEngine for the actual disabling.
   * Sync happens automatically via DataChange$ subscription.
   */
  async DisableAppForUser(appId: string): Promise<boolean> {
    const engine = UserInfoEngine.Instance;
    // The engine will emit DataChange$ after the entity save triggers a refresh
    return await engine.DisableApplication(appId);
  }

  /**
   * Uninstall an application for the current user.
   * Delegates to UserInfoEngine for the actual uninstallation.
   * Sync happens automatically via DataChange$ subscription.
   */
  async UninstallAppForUser(appId: string): Promise<boolean> {
    const engine = UserInfoEngine.Instance;
    // The engine will emit DataChange$ after the entity delete triggers a refresh
    return await engine.UninstallApplication(appId);
  }
}

/**
 * Result of checking a user's access to an application
 */
export interface AppAccessResult {
  /** Status of the access check */
  status: 'accessible' | 'not_found' | 'inactive' | 'not_installed' | 'disabled' | 'not_authorized';
  /** Human-readable message describing the access status */
  message: string;
  /** Name of the application (if found) */
  appName: string;
  /** ID of the application (if found) */
  appId?: string;
  /** The BaseApplication instance (if accessible) */
  app?: BaseApplication;
  /** Whether the user can install/enable this app */
  canInstall?: boolean;
}
