import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { EntitySaveOptions, Metadata, IMetadataProvider, LogError, LogStatus, PermissionConstrainedError, IsSharedAnonymousUserID } from '@memberjunction/core';
import { UserInfoEngine, MJWorkspaceEntity } from '@memberjunction/core-entities';
import { GetMagicLinkSessionScope } from '@memberjunction/ng-auth-services/preload';
import {
  WorkspaceConfiguration,
  WorkspaceTab,
  CreateDefaultWorkspaceConfiguration
} from './interfaces/workspace-configuration.interface';
import { TabRequest } from './interfaces/tab-request.interface';
import {
  BrowserSessionWorkspaceJournalStorage,
  BrowserWorkspaceJournalStorage,
  ShouldUseWorkspaceJournal,
  WorkspaceConfigurationHash,
  WorkspaceJournal
} from './workspace-journal';

/**
 * Options for {@link WorkspaceStateManager.Initialize}.
 */
export interface WorkspaceInitializeOptions {
  /**
   * Adjusts the loaded configuration BEFORE it is published to any subscriber.
   *
   * The shell uses this to make a deep link win on a full page load: the URL's query params
   * are written into the matching restored tab before the tab container mounts that tab's
   * component. Applying them afterwards (when the resolver's queued tab request replays) is
   * too late — the component has already initialised from the saved params, and an async
   * init that writes its selection back can clobber the URL's params entirely.
   *
   * Return the same object for "no change"; a different object is published and persisted.
   */
  PrepareConfiguration?: (config: WorkspaceConfiguration) => WorkspaceConfiguration | Promise<WorkspaceConfiguration>;
}

/**
 * Manages workspace state including tabs, layout, and persistence.
 *
 * Uses a single Workspace.Configuration JSON blob for all state,
 * with debounced saves to minimize database writes.
 */
@Injectable({
  providedIn: 'root'
})
export class WorkspaceStateManager {
  private workspace$ = new BehaviorSubject<MJWorkspaceEntity | null>(null);
  private configuration$ = new BehaviorSubject<WorkspaceConfiguration | null>(null);
  private saveRequest$ = new Subject<void>();
  private loading$ = new BehaviorSubject<boolean>(false);
  private tabBarVisible$ = new BehaviorSubject<boolean>(true);
  private initialized = false;

  /** The user this manager was initialized for (journal key). */
  private userId: string | null = null;

  /** A configuration change has been requested but not yet handed to the database. */
  private savePending = false;

  /**
   * The database save currently running, if any. Saves run one at a time: they share one
   * `MJ: Workspaces` entity instance, and a flush on page hide must not start a second
   * `Save()` on it while the debounced one is still in flight.
   */
  private saveInFlight: Promise<void> | null = null;

  /** The serialized configuration the in-flight save is writing (journaled — see WorkspaceJournalEntry.InFlightConfiguration). */
  private inFlightConfiguration: string | null = null;
  /** Hashes of the configurations sent for save without a confirmed success (journaled — see WorkspaceJournalEntry.UnconfirmedHashes). */
  private readonly unconfirmedHashes = new Set<string>();

  /**
   * Synchronous browser-local snapshot of the newest configuration — see {@link WorkspaceJournal}.
   * Replaceable for tests.
   */
  public Journal: WorkspaceJournal = new WorkspaceJournal(BrowserWorkspaceJournalStorage);

  /**
   * The journal used instead of {@link Journal} for a shared anonymous session: kept in the
   * browser tab and keyed by the tab's magic-link session, so visitors who share the Anonymous user
   * ID never see each other's tabs, including a second visitor who signs in later in the same tab.
   * Replaceable for tests.
   */
  public SharedUserJournal: WorkspaceJournal = new WorkspaceJournal(BrowserSessionWorkspaceJournalStorage, GetMagicLinkSessionScope);

  /**
   * True when the signed-in user is the shared Anonymous principal every anonymous magic-link
   * visitor signs in as. Such a session never reads or saves a `MJ: Workspaces` row: one row
   * would be shared by every visitor, and row-level security gives that user none.
   */
  private sharedAnonymousSession = false;

  /** The journal for this session — see {@link SharedUserJournal}. */
  private get activeJournal(): WorkspaceJournal {
    return this.sharedAnonymousSession ? this.SharedUserJournal : this.Journal;
  }

  /**
   * Optional predicate identifying tabs that belong to the MAIN layout.
   * Tabs failing the predicate (e.g. record tabs under the records-style
   * record-open model, which live in their own layout region) are excluded
   * from ALL main-layout semantics: they never force the main tab bar to
   * appear (shouldShowTabs), are never consumed as the replaceable
   * "temporary tab" by OpenTab, and skip the keep-last-tab-alive rule in
   * CloseTab. Null = every tab is a main-layout tab (classic behavior).
   * Kept as a settable predicate (not an import) because this package sits
   * below the package that owns the record-open style.
   * NOTE: record tabs DOCKED to the workspace ("Move to Workspace")
   * intentionally PASS this filter — they are main-layout tabs.
   */
  public MainLayoutTabFilter: ((tab: WorkspaceTab) => boolean) | null = null;

  /** True when the tab participates in main-layout semantics (see MainLayoutTabFilter) */
  private isMainLayoutTab(tab: WorkspaceTab): boolean {
    return this.MainLayoutTabFilter ? this.MainLayoutTabFilter(tab) : true;
  }

  /**
   * Optional predicate identifying tabs that may be CONSUMED as the
   * replaceable "temporary tab" by OpenTab. Record tabs (docked or not) are
   * deliberately unpinned yet must never be silently replaced by the next
   * nav click — the shell sets this to exclude ALL record tabs under the
   * records style. Null = every unpinned main-layout tab is consumable
   * (classic behavior). Settable predicate for the same layering reason as
   * MainLayoutTabFilter.
   */
  public TempTabConsumptionFilter: ((tab: WorkspaceTab) => boolean) | null = null;

  /** True when the tab may be consumed as OpenTab's replaceable temp tab */
  private isTempTabConsumable(tab: WorkspaceTab): boolean {
    return this.TempTabConsumptionFilter ? this.TempTabConsumptionFilter(tab) : true;
  }

  /**
   * Optional predicate identifying members of the records REGION — the second
   * temp-tab pool. Requests carrying `TempScope: 'records'` consume and cascade
   * within this set only, which is what gives records preview-tab behavior
   * without letting a nav click touch a record (TempTabConsumptionFilter keeps
   * guarding that direction) or a record open touch the nav tab.
   * Settable predicate for the same layering reason as MainLayoutTabFilter.
   * NOTE: record tabs DOCKED to the workspace ("Move to Workspace") must FAIL
   * this filter — docking is an act of investment, and a docked record is a
   * main-layout tab that nothing in either pool may consume.
   */
  public RecordsRegionTabFilter: ((tab: WorkspaceTab) => boolean) | null = null;

  /**
   * True when the tab belongs to the records region. A null filter means no
   * records region is active, so the pool is EMPTY — the inverse default from
   * isMainLayoutTab, and deliberately so: under the classic style a
   * records-scoped request must consume nothing rather than everything.
   */
  private isRecordsRegionTab(tab: WorkspaceTab): boolean {
    return this.RecordsRegionTabFilter ? this.RecordsRegionTabFilter(tab) : false;
  }

  /**
   * Optional explicit metadata provider. When set, used instead of falling back
   * to `Metadata.Provider`. The shell calls `setProvider(this.ProviderToUse)`
   * after acquiring this manager from DI.
   */
  private _provider: IMetadataProvider | null = null;

  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  constructor() {
    // Set up debounced saves
    this.saveRequest$.pipe(
      debounceTime(500) // Wait 500ms after last change
    ).subscribe(() => {
      this.runPendingSave();
    });

    // Flush the debounced save when the page is going away or being backgrounded, so a
    // refresh/close inside the debounce window doesn't drop the newest change. (The journal
    // already holds it locally; this gets it to the database too.) beforeunload is avoided
    // deliberately: registering it makes the page ineligible for the back/forward cache.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => { void this.FlushPendingSave(); });
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') {
            void this.FlushPendingSave();
          }
        });
      }
    }

    // Update tab bar visibility whenever configuration changes
    this.configuration$.subscribe(config => {
      if (config) {
        const shouldShow = this.shouldShowTabs(config);
        this.tabBarVisible$.next(shouldShow);
      }
    });
  }

  /**
   * Observable of the current workspace configuration
   */
  get Configuration(): Observable<WorkspaceConfiguration | null> {
    return this.configuration$.asObservable();
  }

  /**
   * Observable of loading state
   */
  get Loading(): Observable<boolean> {
    return this.loading$.asObservable();
  }

  /**
   * Observable of tab bar visibility
   * Returns false when only 1 tab exists and no tabs are pinned
   * Returns true when 2+ tabs exist OR any tabs are pinned
   */
  get TabBarVisible(): Observable<boolean> {
    return this.tabBarVisible$.asObservable();
  }

  /**
   * Get current configuration synchronously
   */
  GetConfiguration(): WorkspaceConfiguration | null {
    return this.configuration$.value;
  }

  /**
   * Determine if tab bar should be visible
   * - Hide if only 1 tab and no pinned tabs (single-resource view)
   * - Show if 2+ tabs OR any pinned tabs exist
   */
  private shouldShowTabs(config: WorkspaceConfiguration): boolean {
    // Main-layout tabs only — tabs excluded by the filter (e.g. record tabs
    // living in the separate records region) never force the main bar open.
    const tabs = (config.tabs || []).filter(t => this.isMainLayoutTab(t));

    // Always hide if no tabs (shouldn't happen, but defensive)
    if (tabs.length === 0) {
      return false;
    }

    // Check if any tabs are pinned
    const hasPinnedTabs = tabs.some(tab => tab.isPinned);

    // Show tabs if:
    // - 2 or more tabs exist, OR
    // - Any tab is pinned (user wants persistent workspace)
    return tabs.length > 1 || hasPinnedTabs;
  }

  /**
   * Initialize the workspace state for a user
   */
  async Initialize(userId: string, options?: WorkspaceInitializeOptions): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.loading$.next(true);
    this.userId = userId;
    this.sharedAnonymousSession = IsSharedAnonymousUserID(userId);

    try {
      await this.loadWorkspace(userId, options);
      this.initialized = true;
    } finally {
      this.loading$.next(false);
    }
  }

  /**
   * Ephemeral mode: when `window.__MJ_EPHEMERAL_WORKSPACE__ === true` is set
   * (only baked into the regression test Explorer build via Dockerfile.explorer),
   * the workspace neither loads from nor persists to the server. Every fresh
   * BrowserContext starts from a default workspace configuration, so tab/workspace
   * state can never leak across regression tests sharing a user. Production
   * deployments never set this flag, so behavior is unchanged.
   */
  private isEphemeral(): boolean {
    return typeof window !== 'undefined'
      && (window as Window & { __MJ_EPHEMERAL_WORKSPACE__?: boolean }).__MJ_EPHEMERAL_WORKSPACE__ === true;
  }

  /**
   * Load workspace from database using UserInfoEngine for centralized, cached access
   */
  private async loadWorkspace(userId: string, options?: WorkspaceInitializeOptions): Promise<void> {
    if (this.isEphemeral()) {
      // Test mode — skip server load entirely. Just emit a default config so the
      // workspace starts clean for this BrowserContext. No MJWorkspaceEntity is
      // created or read; the DB row (if any) is ignored.
      this.configuration$.next(CreateDefaultWorkspaceConfiguration());
      return;
    }
    // Use UserInfoEngine for centralized, cached workspace loading
    const engine = UserInfoEngine.Instance;

    // Permission-denied ≠ empty — don't auto-create a workspace for denied users, nor for the
    // shared anonymous user (see sharedAnonymousSession).
    if (engine.IsPermissionConstrained || this.sharedAnonymousSession) {
      LogStatus(this.sharedAnonymousSession
        ? '[WorkspaceStateManager] Anonymous session, keeping the workspace in this browser tab only'
        : '[WorkspaceStateManager] UserInfoEngine is permission-constrained, using default workspace configuration');
      // No server row to persist to, but the browser journal still carries this session's
      // tabs across a refresh.
      const journal = this.activeJournal.Read(userId);
      const base = ShouldUseWorkspaceJournal(journal, null, null) && journal
        ? journal.Configuration
        : CreateDefaultWorkspaceConfiguration();
      await this.publishInitialConfiguration(base, options, false);
      return;
    }

    const workspaces = engine.Workspaces;

    if (workspaces.length > 0) {
      const workspace = workspaces[0];
      this.workspace$.next(workspace);

      // Parse configuration or create default
      const configJson = workspace.Configuration;

      const serverConfig = configJson
        ? JSON.parse(configJson) as WorkspaceConfiguration
        : CreateDefaultWorkspaceConfiguration();

      // A refresh inside the debounce/save window left a newer snapshot in the journal than
      // the row we just read (or the row came from a stale local cache): the journal wins,
      // and is pushed to the database.
      const journal = this.activeJournal.Read(userId);
      const useJournal = ShouldUseWorkspaceJournal(journal, workspace.ID, workspace.__mj_UpdatedAt, configJson) && journal != null
        && JSON.stringify(journal.Configuration) !== JSON.stringify(serverConfig);
      if (useJournal) {
        LogStatus('[WorkspaceStateManager] Restoring workspace from the local journal (newer than the saved row)');
      }

      await this.publishInitialConfiguration(useJournal && journal ? journal.Configuration : serverConfig, options, useJournal);
    }
    else {
      // Create new workspace for user
      const md = this.Provider;
      const workspace = await md.GetEntityObject<MJWorkspaceEntity>('MJ: Workspaces', md.CurrentUser);
      workspace.UserID = userId;
      workspace.Name = 'Default';
      workspace.Configuration = JSON.stringify(CreateDefaultWorkspaceConfiguration());

      const saveResult = await workspace.Save();

      if (saveResult) {
        this.workspace$.next(workspace);
        // Through the same path as a loaded row, so a brand-new user's first boot also gets the
        // PrepareConfiguration hook (deep-link precedence) and a journal seeded on the new row.
        await this.publishInitialConfiguration(CreateDefaultWorkspaceConfiguration(), options, false);
      } else {
        console.error('[WorkspaceStateManager.loadWorkspace] Failed to save workspace');
        throw new Error('Failed to create default workspace');
      }
    }
  }

  /**
   * Runs the caller's {@link WorkspaceInitializeOptions.PrepareConfiguration} hook, then
   * publishes the result as the first configuration. Persists when the hook (or the journal)
   * changed what the server holds.
   */
  private async publishInitialConfiguration(
    config: WorkspaceConfiguration,
    options: WorkspaceInitializeOptions | undefined,
    alreadyDiffersFromServer: boolean
  ): Promise<void> {
    let prepared = config;
    if (options?.PrepareConfiguration) {
      try {
        prepared = await options.PrepareConfiguration(config);
      } catch (e) {
        // The hook is an enhancement (deep-link precedence); never let it block startup.
        console.error('[WorkspaceStateManager] PrepareConfiguration failed; using the loaded configuration', e);
        prepared = config;
      }
    }
    this.configuration$.next(prepared);
    if (alreadyDiffersFromServer || prepared !== config) {
      this.requestSave();
    }
    else {
      this.writeJournal(); // seed / re-base the snapshot on the row as loaded
    }
  }

  /**
   * Persist configuration to database (debounced)
   */
  private async persistConfiguration(): Promise<void> {
    if (this.isEphemeral()) {
      // Test mode — no-op. We never persist workspace state in the regression
      // environment so tab/workspace state can't leak across tests.
      return;
    }
    const workspace = this.workspace$.value;
    const config = this.configuration$.value;

    if (workspace && config) {
      const json = JSON.stringify(config);
      workspace.Configuration = json;
      // Journal what this save writes BEFORE it is sent: if the page unloads while it is in flight
      // and the write still lands, the next load recognises the newer row as this browser's own.
      this.inFlightConfiguration = json;
      this.unconfirmedHashes.add(WorkspaceConfigurationHash(json));
      this.writeJournal();
      let saved = false;
      try {
        // No concurrency check: this is the user's own layout row, so the last layout saved wins. With
        // the check, a row changed after this tab read it (another tab or device, or our own save that
        // landed after its response was lost to a dropped connection) refused this save and, since the
        // entity kept its old values, every later save until a page reload, each refusal also writing
        // an MJ: Error Logs row on the server. The cost: a stale tab's next change overwrites a newer
        // layout saved elsewhere, as before MJ 6.2.
        const options = new EntitySaveOptions();
        options.SkipOldValuesCheck = true;
        saved = await workspace.Save(options);
        if (!saved) {
          LogError(`[WorkspaceStateManager] Workspace save failed: ${workspace.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
      } finally {
        if (saved) {
          this.inFlightConfiguration = null;
          this.unconfirmedHashes.clear();
        }
        // Re-base the journal on the stamp this save produced. When the save fails or throws,
        // retain unconfirmed configurations so a reload still recognizes a server-committed write.
        this.writeJournal();
      }
    }
  }

  /**
   * Runs the debounced save if one is still pending (a flush may already have run it). Saves are
   * serialised: a call while one is in flight waits for it, then saves whatever is still pending.
   */
  private runPendingSave(): Promise<void> {
    if (this.saveInFlight) {
      return this.saveInFlight.then(() => this.runPendingSave());
    }
    if (!this.savePending) {
      return Promise.resolve();
    }
    this.savePending = false;
    const run: Promise<void> = this.persistConfiguration()
      .catch((e: unknown) => {
        // A failed save leaves the change in the journal; the next change (or load) retries it.
        console.error('[WorkspaceStateManager] Workspace save failed', e);
      })
      .finally(() => {
        if (this.saveInFlight === run) {
          this.saveInFlight = null;
        }
      });
    this.saveInFlight = run;
    return run;
  }

  /**
   * Persist any change still waiting in the save debounce NOW. Called automatically on
   * `pagehide` and when the page becomes hidden; hosts may also call it before a deliberate
   * reload or sign-out. A no-op when nothing is pending.
   */
  FlushPendingSave(): Promise<void> {
    return this.runPendingSave();
  }

  /** True while a configuration change is waiting for the debounced database save. */
  get HasPendingSave(): boolean {
    return this.savePending;
  }

  /**
   * Request a save (will be debounced)
   */
  private requestSave(): void {
    this.savePending = true;
    this.writeJournal();
    this.saveRequest$.next();
  }

  /** Synchronously snapshot the current configuration to the browser journal. */
  private writeJournal(): void {
    const config = this.configuration$.value;
    if (!config || !this.userId || this.isEphemeral()) {
      return;
    }
    const workspace = this.workspace$.value;
    // Typed Date, but a value that crossed the wire can still be an ISO string at runtime.
    const base: Date | string | null | undefined = workspace?.__mj_UpdatedAt;
    this.activeJournal.Write({
      Version: 1,
      UserID: this.userId,
      WorkspaceID: workspace?.ID ?? null,
      BaseUpdatedAt: base instanceof Date ? base.toISOString() : (base ?? null),
      InFlightConfiguration: this.inFlightConfiguration,
      UnconfirmedHashes: this.unconfirmedHashes.size > 0 ? [...this.unconfirmedHashes] : undefined,
      Configuration: config
    });
  }

  /**
   * Update configuration and request save
   */
  UpdateConfiguration(config: WorkspaceConfiguration): void {
    this.configuration$.next(config);
    this.requestSave();
  }

  /**
   * Reset workspace to a clean default configuration and persist immediately.
   * Used for recovery when stale or corrupted workspace data prevents startup.
   */
  async ResetConfiguration(): Promise<void> {
    const defaultConfig = CreateDefaultWorkspaceConfiguration();
    this.configuration$.next(defaultConfig);
    this.savePending = true;
    this.writeJournal(); // the reset must also replace a (possibly corrupt) local snapshot
    await this.runPendingSave(); // serialised with any save already in flight
  }

  /**
   * Force creation of a new tab, never replacing temporary tabs
   * Used for Shift+Click behavior - checks for existing tab first, only creates new if none exists
   */
  OpenTabForced(request: TabRequest, appColor: string): string {
    const config = this.configuration$.value;
    if (!config) {
      throw new Error('Configuration not initialized');
    }

    // Check for existing tab first - don't allow duplicate tabs
    const existingTab = config.tabs.find(tab => {
      if (tab.applicationId !== request.ApplicationId) return false;

      // For resource-based tabs, match by resourceType in configuration
      if (request.Configuration?.resourceType) {
        // Normalize empty/null/undefined to empty string for comparison
        const requestRecordId = request.ResourceRecordId || '';
        const tabRecordId = tab.resourceRecordId || '';

        // For Custom resource types, also compare navItemName or driverClass
        if (request.Configuration.resourceType === 'Custom') {
          const requestNavItem = request.Configuration.navItemName || '';
          const tabNavItem = tab.configuration?.navItemName || '';
          const requestDriverClass = request.Configuration.driverClass || '';
          const tabDriverClass = tab.configuration?.driverClass || '';

          return tab.configuration.resourceType === request.Configuration.resourceType &&
                 tabRecordId === requestRecordId &&
                 (requestNavItem === tabNavItem || requestDriverClass === tabDriverClass);
        }

        // For Records resource type, also match by Entity name to distinguish between different entity records
        if (request.Configuration.resourceType === 'Records') {
          const requestEntity = (request.Configuration.Entity as string)?.trim().toLowerCase() || '';
          const tabEntity = (tab.configuration?.Entity as string)?.trim().toLowerCase() || '';

          return tab.configuration.resourceType === request.Configuration.resourceType &&
                 tabRecordId === requestRecordId &&
                 requestEntity === tabEntity;
        }

        // For other standard resource types, match by resourceType and recordId
        return tab.configuration.resourceType === request.Configuration.resourceType &&
               tabRecordId === requestRecordId;
      }

      // Legacy: match by entity and viewId
      const requestRecordId = request.ResourceRecordId || '';
      const tabRecordId = tab.resourceRecordId || '';
      return tab.configuration.entity === request.Configuration?.entity &&
             tab.configuration.viewId === request.Configuration?.viewId &&
             tabRecordId === requestRecordId;
    });

    if (existingTab) {
      // Focus existing tab
      const updatedConfig = {
        ...config,
        activeTabId: existingTab.id
      };
      this.UpdateConfiguration(updatedConfig);
      return existingTab.id;
    }

    // No existing tab found - create new pinned tab
    const newTab: WorkspaceTab = {
      id: this.generateUUID(),
      applicationId: request.ApplicationId,
      title: request.Title,
      resourceTypeId: request.ResourceTypeId || '',
      resourceRecordId: request.ResourceRecordId || '',
      isPinned: request.IsPinned || false,
      sequence: config.tabs.length,
      lastAccessedAt: new Date().toISOString(),
      configuration: request.Configuration || {}
    };

    // CRITICAL: If creating a temporary tab, pin all existing temporary tabs
    // first. This ensures only ONE temporary tab exists at any time — per POOL,
    // now that the records region has its own (see TabRequest.TempScope).
    //
    // A records-scoped forced open (shift-click on a record) promotes the
    // region's previous temp record and leaves the nav temp tab alone; that
    // scoping is what replaced the blunt PreservePinState opt-out record opens
    // used to pass. PreservePinState still opts out of the cascade entirely.
    const inCascadeScope = request.TempScope === 'records'
      ? (tab: WorkspaceTab) => this.isRecordsRegionTab(tab)
      : () => true;
    const updatedTabs = !newTab.isPinned && !request.PreservePinState
      ? config.tabs.map(tab => !tab.isPinned && inCascadeScope(tab) ? { ...tab, isPinned: true } : tab)
      : config.tabs;

    this.UpdateConfiguration({
      ...config,
      tabs: [...updatedTabs, newTab],
      activeTabId: newTab.id
    });

    return newTab.id;
  }

  /**
   * Open a tab (new or focus existing)
   */
  OpenTab(request: TabRequest, appColor: string): string {
    const config = this.configuration$.value;
    if (!config) {
      throw new Error('Configuration not initialized');
    }

    // Check for existing tab - match by resource type and record ID for resource-based tabs
    const existingTab = config.tabs.find(tab => {
      const appIdMatch = tab.applicationId === request.ApplicationId;
      if (!appIdMatch) {
        return false;
      }

      // For resource-based tabs, match by resourceType in configuration
      if (request.Configuration?.resourceType) {
        // Normalize empty/null/undefined to empty string for comparison
        // IMPORTANT: Check both ResourceRecordId AND Configuration.recordId
        // because for nav items, the recordId is stored in Configuration, not ResourceRecordId
        const requestRecordId = request.ResourceRecordId || (request.Configuration?.recordId as string) || '';
        const tabRecordId = tab.resourceRecordId || (tab.configuration?.recordId as string) || '';

        // For Custom resource types, also compare navItemName or driverClass
        // to distinguish between different custom resources (Monitor vs Prompts vs Agents, etc.)
        if (request.Configuration.resourceType === 'Custom') {
          const requestNavItem = request.Configuration.navItemName || '';
          const tabNavItem = tab.configuration?.navItemName || '';
          const requestDriverClass = request.Configuration.driverClass || '';
          const tabDriverClass = tab.configuration?.driverClass || '';

          return tab.configuration.resourceType === request.Configuration.resourceType &&
                 tabRecordId === requestRecordId &&
                 (requestNavItem === tabNavItem || requestDriverClass === tabDriverClass);
        }

        // For Records resource type, also match by Entity name to distinguish between different entity records
        if (request.Configuration.resourceType === 'Records') {
          const requestEntity = (request.Configuration.Entity as string)?.trim().toLowerCase() || '';
          const tabEntity = (tab.configuration?.Entity as string)?.trim().toLowerCase() || '';

          return tab.configuration.resourceType === request.Configuration.resourceType &&
                 tabRecordId === requestRecordId &&
                 requestEntity === tabEntity;
        }

        // For other standard resource types, match by resourceType and recordId
        return tab.configuration.resourceType === request.Configuration.resourceType &&
               tabRecordId === requestRecordId;
      }

      // Legacy: match by entity and viewId
      const requestRecordId = request.ResourceRecordId || '';
      const tabRecordId = tab.resourceRecordId || '';
      return tab.configuration.entity === request.Configuration?.entity &&
             tab.configuration.viewId === request.Configuration?.viewId &&
             tabRecordId === requestRecordId;
    });

    if (existingTab) {
      // Focus existing tab AND update its title and configuration.
      // Title and config must be refreshed because in single-resource mode,
      // the same tab gets reused for different nav items within an app.
      const updatedTabs = config.tabs.map(tab =>
        tab.id === existingTab.id
          ? {
              ...tab,
              title: request.Title,
              configuration: { ...tab.configuration, ...request.Configuration }
            }
          : tab
      );
      const updatedConfig = {
        ...config,
        tabs: updatedTabs,
        activeTabId: existingTab.id
      };
      this.UpdateConfiguration(updatedConfig);
      return existingTab.id;
    }

    // Find the temporary tab to replace, within THIS request's pool.
    //
    // 'main' (the default): an unpinned tab from any app. NEVER consume a
    // non-main-layout tab (e.g. an open record under the records style —
    // they're deliberately unpinned, and replacing one here would silently
    // destroy an open record with zero user feedback).
    //
    // 'records': the records region's own temporary tab. Region membership,
    // not record identity, so a record docked to the workspace is excluded
    // from this pool as well as from the main one.
    const tempTab = request.TempScope === 'records'
      ? config.tabs.find(tab => !tab.isPinned && this.isRecordsRegionTab(tab))
      : config.tabs.find(tab => !tab.isPinned && this.isMainLayoutTab(tab) && this.isTempTabConsumable(tab));

    if (tempTab) {
      // Replace temporary tab
      const updatedTabs = config.tabs.map(tab =>
        tab.id === tempTab.id
          ? {
              ...tab,
              applicationId: request.ApplicationId,  // Update app ID for cross-app navigation
              title: request.Title,
              resourceTypeId: request.ResourceTypeId || '',
              resourceRecordId: request.ResourceRecordId || '',
              configuration: request.Configuration || {},
              lastAccessedAt: new Date().toISOString()
            }
          : tab
      );
      this.UpdateConfiguration({
        ...config,
        tabs: updatedTabs,
        activeTabId: tempTab.id
      });

      return tempTab.id;
    }

    // Create new tab
    const newTab: WorkspaceTab = {
      id: this.generateUUID(),
      applicationId: request.ApplicationId,
      title: request.Title,
      resourceTypeId: request.ResourceTypeId || '',
      resourceRecordId: request.ResourceRecordId || '',
      isPinned: false,
      sequence: config.tabs.length,
      lastAccessedAt: new Date().toISOString(),
      configuration: request.Configuration || {}
    };

    this.UpdateConfiguration({
      ...config,
      tabs: [...config.tabs, newTab],
      activeTabId: newTab.id
    });

    return newTab.id;
  }

  /**
   * Close a tab
   */
  CloseTab(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;

    // No-op when the tab is already gone — layout-driven close events can
    // arrive for tabs a configuration sync already removed; re-emitting an
    // unchanged config from inside a subscription pass invites re-entrancy.
    const closingTab = config.tabs.find(t => t.id === tabId);
    if (!closingTab) return;

    // Check if this is the last tab. The keep-alive rule (retain the tab,
    // just unpin) exists so the MAIN region never renders an empty
    // workspace — it must NOT apply to non-main-layout tabs (records):
    // keeping a closed record alive makes the records region re-create the
    // tab the user just closed, forever. Records close outright; the
    // records host is responsible for backfilling an empty workspace.
    const wouldBeLastTab = config.tabs.length === 1 && config.tabs[0].id === tabId
      && this.isMainLayoutTab(closingTab);

    // CRITICAL: If closing the last tab, keep it in the array but mark as unpinned
    // This allows single-resource mode to work while preserving tab data for nav highlighting
    let updatedTabs: typeof config.tabs;
    if (wouldBeLastTab) {
      // Keep the tab but ensure it's unpinned (triggers single-resource mode)
      updatedTabs = config.tabs.map(tab =>
        tab.id === tabId ? { ...tab, isPinned: false } : tab
      );
    } else {
      // Normal case: remove the tab from array
      updatedTabs = config.tabs.filter(tab => tab.id !== tabId);
    }

    // Update active tab if needed
    let activeTabId = config.activeTabId;
    if (activeTabId === tabId && !wouldBeLastTab) {
      // Find next tab to activate (only when not keeping the last tab)
      const closedIndex = config.tabs.findIndex(tab => tab.id === tabId);
      const nextTab = updatedTabs[closedIndex] || updatedTabs[closedIndex - 1];
      activeTabId = nextTab?.id || null;
    }

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs,
      activeTabId
    });
  }

  /**
   * Close all tabs except the specified one
   */
  CloseOtherTabs(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;

    // Keep only the specified tab
    const updatedTabs = config.tabs.filter(tab => tab.id === tabId);

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs,
      activeTabId: tabId
    });
  }

  /**
   * Close all tabs to the right of the specified tab
   */
  CloseTabsToRight(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;

    const tabIndex = config.tabs.findIndex(tab => tab.id === tabId);
    if (tabIndex === -1) return;

    // Keep only tabs up to and including the specified tab
    const updatedTabs = config.tabs.slice(0, tabIndex + 1);

    // Update active tab if it was closed
    let activeTabId = config.activeTabId;
    if (!updatedTabs.find(tab => tab.id === activeTabId)) {
      activeTabId = tabId;
    }

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs,
      activeTabId
    });
  }

  /**
   * Clear the saved layout structure.
   * This is used to recover from corrupted layouts - tabs will be recreated fresh.
   */
  ClearLayout(): void {
    const config = this.configuration$.value;
    if (!config) return;

    this.UpdateConfiguration({
      ...config,
      layout: undefined // Clear the layout, tabs will be recreated fresh
    });
  }

  /**
   * Pin a tab, idempotently. Used to PROMOTE a records-region preview tab the
   * moment its form enters edit mode (VS Code's promote-on-modify): a promoted
   * tab is pinned, so it is neither replaceable by the next plain open nor
   * rendered italic. Unlike TogglePin this never unpins, and it emits NO
   * configuration update when the tab is already pinned or does not exist —
   * new-record tabs are born pinned and report edit mode on init, so a
   * non-idempotent pin would persist workspace state on every new record.
   */
  PinTab(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;
    const tab = config.tabs.find(t => t.id === tabId);
    if (!tab || tab.isPinned) return;

    this.UpdateConfiguration({
      ...config,
      tabs: config.tabs.map(t => (t.id === tabId ? { ...t, isPinned: true } : t))
    });
  }

  /**
   * Toggle pin state of a tab
   */
  TogglePin(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;

    const updatedTabs = config.tabs.map(tab =>
      tab.id === tabId
        ? { ...tab, isPinned: !tab.isPinned }
        : tab
    );

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs
    });
  }

  /**
   * Set active tab
   */
  SetActiveTab(tabId: string): void {
    const config = this.configuration$.value;
    if (!config) return;

    // Update last accessed time
    const updatedTabs = config.tabs.map(tab =>
      tab.id === tabId
        ? { ...tab, lastAccessedAt: new Date().toISOString() }
        : tab
    );

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs,
      activeTabId: tabId
    });
  }

  /**
   * Update tab sequences after reorder
   */
  UpdateTabSequences(tabIds: string[]): void {
    const config = this.configuration$.value;
    if (!config) return;

    const updatedTabs = config.tabs.map(tab => {
      const newSequence = tabIds.indexOf(tab.id);
      return newSequence >= 0 ? { ...tab, sequence: newSequence } : tab;
    }).sort((a, b) => a.sequence - b.sequence);

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs
    });
  }

  /**
   * Update layout configuration
   */
  UpdateLayout(layout: WorkspaceConfiguration['layout']): void {
    const config = this.configuration$.value;
    if (!config) return;

    this.UpdateConfiguration({
      ...config,
      layout
    });
  }

  /**
   * Update the RECORDS region layout (the separate Golden Layout hosting
   * record tabs under the records-style record-open model).
   */
  UpdateRecordsLayout(recordsLayout: WorkspaceConfiguration['recordsLayout']): void {
    const config = this.configuration$.value;
    if (!config) return;

    this.UpdateConfiguration({
      ...config,
      recordsLayout
    });
  }

  /**
   * Get tab by ID
   */
  GetTab(tabId: string): WorkspaceTab | undefined {
    return this.configuration$.value?.tabs.find(tab => tab.id === tabId);
  }

  /**
   * Get tabs for a specific application
   */
  GetAppTabs(appId: string): WorkspaceTab[] {
    return this.configuration$.value?.tabs.filter(tab => tab.applicationId === appId) || [];
  }

  /**
   * Update the title of a specific tab
   */
  UpdateTabTitle(tabId: string, newTitle: string): void {
    const config = this.configuration$.value;
    if (!config) {
      return;
    }

    const existing = config.tabs.find(tab => tab.id === tabId);
    if (!existing || existing.title === newTitle) {
      return;
    }

    const updatedTabs = config.tabs.map(tab =>
      tab.id === tabId ? { ...tab, title: newTitle } : tab
    );

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs
    });
  }

  /**
   * Update the configuration of a specific tab.
   * Merges the provided partial configuration with the existing tab configuration.
   * @param tabId The ID of the tab to update
   * @param configUpdate Partial configuration to merge with existing configuration
   */
  UpdateTabConfiguration(tabId: string, configUpdate: Partial<WorkspaceTab['configuration']>): void {
    const config = this.configuration$.value;
    if (!config) {
      return;
    }

    const updatedTabs = config.tabs.map(tab => {
      if (tab.id === tabId) {
        return {
          ...tab,
          configuration: {
            ...tab.configuration,
            ...configUpdate
          }
        };
      }
      return tab;
    });

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs
    });
  }

  /**
   * Update a tab's top-level `resourceRecordId` (and mirror it into `configuration.recordId`).
   *
   * Used when a "new record" tab transitions to a saved record — the tab was opened with
   * an empty recordId, but once the user saves, the tab now represents an actual record.
   * Without this, the next "Create New Record" request would match this tab (both have
   * empty `resourceRecordId`) and focus the stale form instead of opening a fresh one.
   *
   * Also clears `configuration.isNew` since the record now exists.
   */
  UpdateTabResourceRecordId(tabId: string, newRecordId: string): void {
    const config = this.configuration$.value;
    if (!config) {
      return;
    }

    const updatedTabs = config.tabs.map(tab => {
      if (tab.id === tabId) {
        const { isNew: _isNew, ...restConfig } = tab.configuration;
        return {
          ...tab,
          resourceRecordId: newRecordId,
          configuration: {
            ...restConfig,
            recordId: newRecordId
          }
        };
      }
      return tab;
    });

    this.UpdateConfiguration({
      ...config,
      tabs: updatedTabs
    });
  }

  /**
   * Get the ID of the currently active tab
   */
  GetActiveTabId(): string | null {
    return this.configuration$.value?.activeTabId ?? null;
  }

  /**
   * Generate UUID for new tabs
   */
  private generateUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
}
