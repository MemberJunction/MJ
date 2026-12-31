import {
  ApplicationInfo,
  BaseEngine,
  BaseEnginePropertyConfig,
  BaseEntity,
  BaseEntityEvent,
  IMetadataProvider,
  IsSharedAnonymousUserID,
  LogError,
  LogStatus,
  PermissionConstrainedError,
  RegisterForStartup,
  RunView,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Observable } from 'rxjs';

/**
 * Status indicating why a user can or cannot access an application.
 * - 'installed_active': User has UserApplication record with IsActive=true
 * - 'installed_inactive': User has UserApplication record with IsActive=false
 * - 'not_installed': User has no UserApplication record for this app
 * - 'not_authorized': User's roles do not grant access to the application
 */
export type UserApplicationAccessStatus = 'installed_active' | 'installed_inactive' | 'not_installed' | 'not_authorized';

/**
 * Optional filter that consuming projects can register to customize
 * application access checks. Called by `UserHasApplicationAccess()` after
 * the default global role check. The filter receives the result of the
 * default check and can override it.
 *
 * @param applicationId - The application being checked
 * @param defaultAccess - The result of the default global role check
 * @param user - The current UserInfo (includes TenantContext if set by middleware)
 * @returns Whether the user should have access to the application
 */
export type ApplicationAccessFilter = (
  applicationId: string,
  defaultAccess: boolean,
  user: UserInfo
) => boolean;

/**
 * Optional filter that consuming projects can register to customize
 * application admin checks. Called by `UserCanAdminApplication()` after
 * the default global role check.
 *
 * @param applicationId - The application being checked
 * @param defaultCanAdmin - The result of the default global role check
 * @param user - The current UserInfo (includes TenantContext if set by middleware)
 * @returns Whether the user should have admin access to the application
 */
export type ApplicationAdminFilter = (
  applicationId: string,
  defaultCanAdmin: boolean,
  user: UserInfo
) => boolean;

import {
  MJApplicationRoleEntity,
  MJUserNotificationEntity,
  MJUserNotificationTypeEntity,
  MJWorkspaceEntity,
  MJUserApplicationEntity,
  MJUserFavoriteEntity,
  MJUserRecordLogEntity,
  MJUserSettingEntity,
  MJUserNotificationPreferenceEntity,
} from '../generated/entity_subclasses';

/**
 * MJ-127: Engine properties holding per-user row sets that server processes (`ProviderType === 'Database'`)
 * must not load. A browser loads them filtered to its own user (`UserID='...'`); a server serves every
 * user, so loading them without a filter cached every user's rows process-wide.
 * (`MJ: User Notifications`, `MJ: User Settings`, and `MJ: User Notification Preferences` are already
 * excluded from server `Config` and cleared by {@link clearServerSensitiveCaches}.)
 */
const SERVER_SKIPPED_PER_USER_PROPERTIES: ReadonlyMap<string, string> = new Map([
  ['_workspaces', 'MJ: Workspaces'],
  ['_userApplications', 'MJ: User Applications'],
  ['_userFavorites', 'MJ: User Favorites'],
]);

/**
 * UserInfoEngine is a singleton engine that provides centralized access to user-specific data
 * including notifications, workspaces, applications and favorites.
 *
 * Record logs (`MJ: User Record Logs`) are deliberately not cached here: a row is written every time a
 * user opens a record, so caching them would turn every record open into a cache update in every
 * process holding the engine. Use {@link LoadRecentRecordLogs} to query them on demand.
 *
 * This engine consolidates multiple user-related RunView calls into a single batched load,
 * improving performance and enabling local caching for faster subsequent access.
 *
 * Usage:
 * ```typescript
 * // Get the instance (auto-configured on startup)
 * const engine = UserInfoEngine.Instance;
 *
 * // Access user data
 * const notifications = engine.UserNotifications;
 * const workspace = engine.CurrentWorkspace;
 * const apps = engine.UserApplications;
 * ```
 *
 * Note: This engine filters all data by the current user's ID automatically.
 * On the server side, you must call Config() with contextUser to specify which user's data to load.
 */
@RegisterForStartup()
export class UserInfoEngine extends BaseEngine<UserInfoEngine> {
  /**
   * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application.
   * Do not directly create new instances of it, always use this method to get the instance.
   */
  public static get Instance(): UserInfoEngine {
    return super.getInstance<UserInfoEngine>();
  }

  // Private storage for entity data
  private _userNotifications: MJUserNotificationEntity[] = [];
  private _workspaces: MJWorkspaceEntity[] = [];
  private _userApplications: MJUserApplicationEntity[] = [];
  private _userFavorites: MJUserFavoriteEntity[] = [];
  private _userSettings: MJUserSettingEntity[] = [];
  /**
   * Settings the shared anonymous user set in this browser session (see setSessionOnlySetting).
   * They exist nowhere else, so every reload of `_userSettings` carries them over.
   */
  private _sessionOnlySettings: MJUserSettingEntity[] = [];

  // Notification types (global - not user-specific)
  private _notificationTypes: MJUserNotificationTypeEntity[] = [];
  // User notification preferences (user-specific)
  private _userNotificationPreferences: MJUserNotificationPreferenceEntity[] = [];
  // Application role assignments (global - not user-specific)
  private _applicationRoles: MJApplicationRoleEntity[] = [];

  // Optional filters for customizing application access/admin checks (e.g., tenant-scoped roles)
  private _applicationAccessFilter: ApplicationAccessFilter | null = null;
  private _applicationAdminFilter: ApplicationAdminFilter | null = null;

  // Track the user ID and provider we loaded data for
  private _loadedForUserId: string | null = null;
  private _loadedForProvider: IMetadataProvider | null = null;
  // Track the user ID whose client-side sensitive entities (notifications, settings, notification preferences) were loaded
  private _clientSensitiveLoadedForUserId: string | null = null;
  // Track client-side permission denials for sensitive entities loaded outside BaseEnginePropertyConfig
  private _sensitivePermissionDenied: Set<string> = new Set();

  // Preserve the effective UserInfo used for client-side sensitive entity loads so remote-invalidate refreshes use the same user
  private _clientSensitiveUser: UserInfo | undefined = undefined;

  // Track in-progress CreateDefaultApplications calls keyed by normalized user ID so concurrent
  // calls coalesce per user rather than blocking different users on a multi-user server (MJ-127).
  private _createDefaultAppsPromises: Map<string, Promise<MJUserApplicationEntity[]>> = new Map();

  // ========================================================================
  // DEBOUNCED SETTINGS SUPPORT
  // ========================================================================

  /**
   * Debounce time in milliseconds for SetSettingDebounced calls.
   * Default is 500ms. Change via the SettingsDebounceMs setter.
   */
  private _settingsDebounceMs: number = 500;

  /**
   * Map of pending setting updates keyed by `${normalizedUserId}:${settingKey}` ->
   * `{ settingKey, value, contextUser, timestamp }`.
   * Keying by user ID prevents concurrent server-side or multi-user debounced writes
   * from colliding or leaking across users.
   */
  private _pendingSettings: Map<string, { settingKey: string; value: string; contextUser?: UserInfo; timestamp: number }> = new Map();

  /**
   * Engine properties already reported as permission-constrained by
   * {@link readIfPermitted}, so the notice is logged once per property per process
   * rather than on every read (notification badges re-read on every emission).
   */
  private _permissionNoticesLogged: Set<string> = new Set();

  /**
   * MJ-127: Accessors already reported by {@link serverPerUserNotHeld}, so the notice is logged
   * once per accessor rather than on every read.
   */
  private _serverPerUserNoticeLogged: Set<string> = new Set();

  /**
   * Timer handle for the debounce flush
   */
  private _settingsDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Promise that resolves when the current flush operation completes.
   * Used to prevent concurrent flush operations.
   */
  private _flushPromise: Promise<void> | null = null;

  /**
   * Configures the engine by loading user-specific metadata from the database.
   * All entities are filtered by the current user's ID and cached locally for performance.
   *
   * @param forceRefresh - If true, forces a refresh from the server even if data is cached
   * @param contextUser - The user context (required for server-side, auto-detected on client)
   * @param provider - Optional custom metadata provider
   */
  public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
    const md = provider ?? this.ProviderToUse;
    const userId = contextUser?.ID || md?.CurrentUser?.ID;

    if (!userId) {
      console.warn('UserInfoEngine: No user context available, skipping configuration');
      return;
    }

    // On the client (Network/GraphQL provider), filter user-specific entities by UserID
    // to avoid loading all users' data. On the server (Database provider), do not load
    // per-user entities into process-global memory at all (MJ-127).
    const isServerSide = this.isServerProvider(md);
    const isClientSide = md?.ProviderType === 'Network';

    // Check if we need to reload due to user change.
    // Only client-side instances filter by UserID (`userFilter` below); server-side instances
    // hold only global tables, so a different caller's contextUser must NOT force a reload
    // or clobber `_loadedForUserId`.
    if (isClientSide && this._loadedForUserId && !UUIDsEqual(this._loadedForUserId, userId)) {
      forceRefresh = true; // Force refresh if client user changed
    }

    const userFilter = isClientSide && userId ? `UserID='${EscapeSQLString(userId)}'` : undefined;

    // Sensitive per-user entities (`MJ: User Notifications`, `MJ: User Settings`,
    // `MJ: User Notification Preferences`) are intentionally excluded from BaseEnginePropertyConfig
    // so they are NEVER loaded into process-global server memory across users.
    // On client (`Network`) providers they are loaded per-user below via RunViews;
    // on server (`Database`) providers callers use the async per-user Load* methods.
    const configs: Partial<BaseEnginePropertyConfig>[] = [
      {
        Type: 'entity',
        EntityName: 'MJ: User Notification Types',
        PropertyName: '_notificationTypes',
        CacheLocal: true,
        // Global reference table — no user filter
      },
      {
        Type: 'entity',
        EntityName: 'MJ: Workspaces',
        PropertyName: '_workspaces',
        CacheLocal: true,
        Filter: userFilter,
      },
      {
        Type: 'entity',
        EntityName: 'MJ: User Applications',
        PropertyName: '_userApplications',
        CacheLocal: true,
        Filter: userFilter,
        // Short debounce (vs the 1500ms BaseEngine default). The app switcher, the
        // Home dashboard, and the shell all derive their app lists from this cache
        // via DataChange$, so a save from the app-config dialog should reach the UI
        // near-instantly. Writes to this entity are rare and the per-user row set is
        // tiny, so an occasional extra refresh costs nothing.
        DebounceTime: 200,
      },
      {
        Type: 'entity',
        EntityName: 'MJ: User Favorites',
        PropertyName: '_userFavorites',
        CacheLocal: true,
        Filter: userFilter,
      },
      {
        Type: 'entity',
        EntityName: 'MJ: Application Roles',
        PropertyName: '_applicationRoles',
        CacheLocal: true,
        // Global reference table — no user filter
      },
    ];

    const configsToLoad = isServerSide
      ? configs.filter((c) => !c.PropertyName || !SERVER_SKIPPED_PER_USER_PROPERTIES.has(c.PropertyName))
      : configs;

    const previousLoadedUserId = this._loadedForUserId;
    const previousLoadedProvider = this._loadedForProvider;
    const relabel = isClientSide || forceRefresh || !this._loadedForUserId;
    if (relabel) {
      this._loadedForUserId = userId;
      this._loadedForProvider = md ?? null;
    }

    try {
      await super.Load(configsToLoad, provider, forceRefresh, contextUser);
      if (relabel) {
        // `SetProvider` is first-wins and a same-user Config may skip the load, so the rows came
        // from the provider this engine is bound to, not necessarily `md`: record that one.
        this._loadedForProvider = this.ProviderToUse ?? null;
      }
      if (isClientSide) {
        const effectiveUser = contextUser ?? md.CurrentUser;
        await this.loadClientSensitiveEntities(md, userId, effectiveUser, Boolean(forceRefresh));
      } else if (isServerSide) {
        this.clearServerSensitiveCaches();
      }
    } catch (error) {
      this._loadedForUserId = previousLoadedUserId;
      this._loadedForProvider = previousLoadedProvider;
      throw error;
    }
  }

  /**
   * Returns true only when running against a `Database` provider (server process).
   * Gating on `=== 'Database'` preserves existing behavior when `ProviderType` is `'Network'`
   * or omitted in unit-test mocks.
   */
  private isServerProvider(provider?: IMetadataProvider): boolean {
    const md = provider ?? this.ProviderToUse;
    return md?.ProviderType === 'Database';
  }

  /**
   * MJ-127: Returns true on a server process (`ProviderType === 'Database'`) for one of the
   * skipped per-user tables, logging a one-time notice per accessor so callers expecting cached
   * rows leave a trace rather than failing silently.
   */
  private serverPerUserNotHeld(propertyName: string, accessor: string): boolean {
    if (!this.isServerProvider()) {
      return false;
    }
    if (!this._serverPerUserNoticeLogged.has(accessor)) {
      this._serverPerUserNoticeLogged.add(accessor);
      const entityName = SERVER_SKIPPED_PER_USER_PROPERTIES.get(propertyName) ?? propertyName;
      LogStatus(
        `UserInfoEngine.${accessor}: a server process does not hold ${entityName} rows (MJ-127), so this returns none. Read the entity for the user in question instead.`,
      );
    }
    return true;
  }

  /**
   * Checks whether a property was skipped due to read permission denial, covering both
   * `BaseEnginePropertyConfig`-managed properties and client-loaded sensitive properties.
   */
  public override IsPropertyPermissionConstrained(propertyName: string): boolean {
    return this._sensitivePermissionDenied.has(propertyName) || super.IsPropertyPermissionConstrained(propertyName);
  }

  /**
   * Clears process-global per-user entity arrays on server (`Database`) providers so
   * per-user notifications, settings, notification preferences, workspaces, applications,
   * and favorites are never held in shared memory.
   */
  private clearServerSensitiveCaches(): void {
    this._userNotifications = [];
    this._userSettings = [];
    this._sessionOnlySettings = [];
    this._userNotificationPreferences = [];
    this._workspaces = [];
    this._userApplications = [];
    this._userFavorites = [];
    this._clientSensitiveLoadedForUserId = null;
    this._clientSensitiveUser = undefined;
    this._sensitivePermissionDenied.clear();
    this._pendingSettings.clear();
  }

  /**
   * Loads the three Phase 1 sensitive per-user entities (`MJ: User Notifications`,
   * `MJ: User Settings`, `MJ: User Notification Preferences`) on client (`Network`) providers
   * in a single batched `RunViews` call scoped to `userId`.
   */
  private async loadClientSensitiveEntities(
    md: IMetadataProvider,
    userId: string,
    effectiveUser: UserInfo | undefined,
    forceRefresh: boolean,
  ): Promise<void> {
    if (!forceRefresh && this._clientSensitiveLoadedForUserId && UUIDsEqual(this._clientSensitiveLoadedForUserId, userId)) {
      return;
    }
    if (typeof RunView?.FromMetadataProvider !== 'function') {
      return;
    }
    const rv = RunView.FromMetadataProvider(md);
    if (typeof rv?.RunViews !== 'function') {
      return;
    }

    if (this._clientSensitiveLoadedForUserId && !UUIDsEqual(this._clientSensitiveLoadedForUserId, userId)) {
      this._clientSensitiveLoadedForUserId = null;
      this._sessionOnlySettings = [];
      this.assignSensitiveArray('_userNotifications', []);
      this.assignSensitiveArray('_userSettings', []);
      this.assignSensitiveArray('_userNotificationPreferences', []);
    }

    this._sensitivePermissionDenied.clear();
    const userFilter = `UserID='${EscapeSQLString(userId)}'`;
    const specs: Array<{ entityName: string; propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences' }> = [
      { entityName: 'MJ: User Notifications', propName: '_userNotifications' },
      { entityName: 'MJ: User Settings', propName: '_userSettings' },
      { entityName: 'MJ: User Notification Preferences', propName: '_userNotificationPreferences' },
    ];

    const viewsToRun: RunViewParams[] = [];
    const propsToPopulate: Array<'_userNotifications' | '_userSettings' | '_userNotificationPreferences'> = [];
    for (const spec of specs) {
      if (this.isClientReadDenied(md, spec.entityName, effectiveUser)) {
        this._sensitivePermissionDenied.add(spec.propName);
        this.assignSensitiveArray(spec.propName, []);
      } else {
        viewsToRun.push({
          EntityName: spec.entityName,
          ExtraFilter: userFilter,
          ResultType: 'entity_object',
          BypassCache: forceRefresh,
        });
        propsToPopulate.push(spec.propName);
      }
    }

    let allSucceeded = true;
    if (viewsToRun.length > 0) {
      const results = await rv.RunViews(viewsToRun, effectiveUser);
      for (let i = 0; i < propsToPopulate.length; i++) {
        const propName = propsToPopulate[i];
        const res = results[i];
        if (res?.Success) {
          this.assignSensitiveArray(propName, res.Results ?? []);
        } else {
          allSucceeded = false;
          LogError(`UserInfoEngine: failed to load ${viewsToRun[i].EntityName}: ${res?.ErrorMessage ?? 'unknown error'}`);
        }
      }
    }

    if (allSucceeded) {
      this._clientSensitiveLoadedForUserId = userId;
      this._clientSensitiveUser = effectiveUser;
    } else {
      this._clientSensitiveLoadedForUserId = null;
      this._clientSensitiveUser = effectiveUser;
    }
  }

  private isClientReadDenied(md: IMetadataProvider, entityName: string, user: UserInfo | undefined): boolean {
    if (!user || typeof md.EntityByName !== 'function') {
      return false;
    }
    const entityInfo = md.EntityByName(entityName);
    if (!entityInfo || typeof entityInfo.GetUserPermisions !== 'function') {
      return false;
    }
    return !entityInfo.GetUserPermisions(user).CanRead;
  }

  private assignSensitiveArray(
    propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences',
    rows: unknown[],
  ): void {
    if (propName === '_userNotifications') {
      this._userNotifications = rows as MJUserNotificationEntity[];
    } else if (propName === '_userSettings') {
      const loaded = rows as MJUserSettingEntity[];
      this._userSettings = this._sessionOnlySettings.length > 0
        ? [...loaded.filter((s) => !this._sessionOnlySettings.some((o) => o.Setting === s.Setting)), ...this._sessionOnlySettings]
        : loaded;
    } else {
      this._userNotificationPreferences = rows as MJUserNotificationPreferenceEntity[];
    }
    if (typeof this.emitPropertyChange === 'function') {
      this.emitPropertyChange(propName);
    }
  }

  private readSensitiveData<E>(propertyName: string, entityName: string): E[] {
    if (this._sensitivePermissionDenied.has(propertyName)) {
      throw new PermissionConstrainedError(this.constructor.name, [entityName]);
    }
    return this.GetConfigData<E>(propertyName);
  }

  /**
   * Keeps client-side sensitive entity arrays reactive on local saves/deletes and remote invalidations
   * without storing those entities in server-side process-global `BaseEngine` caches.
   */
  protected override async HandleIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
    if (this.ProviderToUse?.ProviderType === 'Network' && this._loadedForUserId) {
      const handled = await this.handleClientSensitiveEntityEvent(event);
      if (handled) {
        return true;
      }
    }
    return await super.HandleIndividualBaseEntityEvent(event);
  }

  private async handleClientSensitiveEntityEvent(event: BaseEntityEvent): Promise<boolean> {
    if (event.type === 'remote-invalidate') {
      const payload = event.payload as { entityName?: string } | undefined;
      const entityName = event.entityName ?? payload?.entityName;
      const target = this.resolveSensitivePropertyForEntity(entityName);
      if (!target) {
        return false;
      }
      await this.refreshSingleClientSensitiveEntity(target.entityName, target.propName);
      return true;
    }

    if (event.type !== 'save' && event.type !== 'delete') {
      return false;
    }
    const entityName = event.baseEntity?.EntityInfo?.Name;
    const target = this.resolveSensitivePropertyForEntity(entityName);
    if (!target || this._sensitivePermissionDenied.has(target.propName)) {
      return Boolean(target);
    }

    this.applyClientSensitiveMutation(target.propName, event.type, event.baseEntity);
    return true;
  }

  private resolveSensitivePropertyForEntity(
    entityName: string | undefined,
  ): { entityName: string; propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences' } | null {
    const normalized = entityName?.trim().toLowerCase();
    if (normalized === 'mj: user notifications') {
      return { entityName: 'MJ: User Notifications', propName: '_userNotifications' };
    }
    if (normalized === 'mj: user settings') {
      return { entityName: 'MJ: User Settings', propName: '_userSettings' };
    }
    if (normalized === 'mj: user notification preferences') {
      return { entityName: 'MJ: User Notification Preferences', propName: '_userNotificationPreferences' };
    }
    return null;
  }

  private applyClientSensitiveMutation(
    propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences',
    eventType: 'save' | 'delete',
    entity: BaseEntity,
  ): void {
    const recordId = Reflect.get(entity, 'ID') as string | undefined;
    const recordUserId = Reflect.get(entity, 'UserID') as string | undefined;
    if (!recordId || (recordUserId && this._loadedForUserId && !UUIDsEqual(recordUserId, this._loadedForUserId))) {
      return;
    }
    const list = this.getSensitiveArray(propName);
    const idx = list.findIndex((row) => UUIDsEqual(row.ID, recordId));
    if (eventType === 'delete') {
      if (idx >= 0) {
        list.splice(idx, 1);
        this.emitPropertyChange(propName);
      }
      return;
    }
    if (idx >= 0) {
      list[idx] = entity as never;
    } else {
      list.push(entity as never);
    }
    this.emitPropertyChange(propName);
  }

  private getSensitiveArray(
    propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences',
  ): Array<{ ID: string }> {
    if (propName === '_userNotifications') {
      return this._userNotifications;
    }
    if (propName === '_userSettings') {
      return this._userSettings;
    }
    return this._userNotificationPreferences;
  }

  private async refreshSingleClientSensitiveEntity(
    entityName: string,
    propName: '_userNotifications' | '_userSettings' | '_userNotificationPreferences',
  ): Promise<void> {
    const md = this.ProviderToUse;
    const userId = this._loadedForUserId;
    if (!md || !userId || this._sensitivePermissionDenied.has(propName) || typeof RunView?.FromMetadataProvider !== 'function') {
      return;
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView(
      {
        EntityName: entityName,
        ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      this._clientSensitiveUser ?? md.CurrentUser,
    );
    if (result.Success) {
      this.assignSensitiveArray(propName, result.Results ?? []);
    }
  }

  // ========================================================================
  // OBSERVABLE ACCESSORS
  // ========================================================================

  /**
   * Observable stream of the notifications cache array. Emits the current array on subscribe
   * and re-emits whenever the cache is mutated (save, delete, remote-invalidate, refresh).
   *
   * Emits the raw unfiltered cache (all users). Consumers that need per-user filtering should
   * `pipe(map(...))` — the public {@link UserNotifications} getter applies the current-user filter.
   */
  public get UserNotifications$(): Observable<MJUserNotificationEntity[]> {
    return this.ObserveProperty<MJUserNotificationEntity>('_userNotifications');
  }

  /**
   * Observable stream of the user favorites cache array. Emits the current array on subscribe
   * and re-emits whenever the cache is mutated.
   */
  public get UserFavorites$(): Observable<MJUserFavoriteEntity[]> {
    return this.ObserveProperty<MJUserFavoriteEntity>('_userFavorites');
  }

  /**
   * Observable stream of the user applications cache array. Emits the current array on subscribe
   * and re-emits whenever the cache is mutated.
   */
  public get UserApplications$(): Observable<MJUserApplicationEntity[]> {
    return this.ObserveProperty<MJUserApplicationEntity>('_userApplications');
  }

  // ========================================================================
  // PUBLIC ACCESSORS
  // ========================================================================

  /**
   * Get all notifications for the current user, ordered by creation date (newest first).
   * On server (`Database`) providers, notifications are not cached globally — use {@link LoadNotificationsForUser}.
   */
  public get UserNotifications(): MJUserNotificationEntity[] {
    if (!this._loadedForUserId) return [];
    return this.readSensitiveData<MJUserNotificationEntity>('_userNotifications', 'MJ: User Notifications')
      .filter((n) => UUIDsEqual(n.UserID, this._loadedForUserId))
      .sort((a, b) => new Date(b.Get('__mj_CreatedAt')).getTime() - new Date(a.Get('__mj_CreatedAt')).getTime());
  }

  /**
   * Get all settings for the current user.
   * On server (`Database`) providers, settings are not cached globally — use {@link LoadSettingsForUser} or {@link LoadSetting}.
   */
  public get UserSettings(): MJUserSettingEntity[] {
    if (!this._loadedForUserId) return [];
    return this.readSensitiveData<MJUserSettingEntity>('_userSettings', 'MJ: User Settings')
      .filter((s) => UUIDsEqual(s.UserID, this._loadedForUserId));
  }

  /**
   * Loads all `MJ: User Settings` rows for a user via a per-user `RunView` (safe on multi-user servers).
   */
  public async LoadSettingsForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserSettingEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    if (md.ProviderType === 'Network' && this._loadedForUserId && UUIDsEqual(this._loadedForUserId, user.ID)) {
      return this.readIfPermitted('_userSettings', () => this.UserSettings);
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserSettingEntity>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadSettingsForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /**
   * Loads a single `MJ: User Settings` value for a user (per-user `RunView` on servers, local cache on clients).
   */
  public async LoadSetting(
    settingKey: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<string | undefined> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return undefined;
    }
    if (md.ProviderType === 'Network') {
      return this.GetSetting(settingKey);
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserSettingEntity>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}' AND Setting='${EscapeSQLString(settingKey)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadSetting: failed for '${settingKey}': ${result.ErrorMessage}`);
      return undefined;
    }
    return result.Results[0]?.Value ?? undefined;
  }

  /**
   * Loads `MJ: User Notifications` for a user via a per-user `RunView`, newest first (safe on multi-user servers).
   */
  public async LoadNotificationsForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    maxItems?: number,
  ): Promise<MJUserNotificationEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserNotificationEntity>(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        OrderBy: '__mj_CreatedAt DESC',
        ...(maxItems != null && maxItems > 0 ? { MaxRows: maxItems } : {}),
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadNotificationsForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /**
   * Loads all `MJ: User Notification Preferences` rows for a target user via `RunView` (safe on multi-user servers).
   */
  public async LoadNotificationPreferencesForUser(
    userId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserNotificationPreferenceEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user || !userId) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserNotificationPreferenceEntity>(
      {
        EntityName: 'MJ: User Notification Preferences',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadNotificationPreferencesForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /**
   * Loads a single `MJ: User Notification Preferences` row for `(userId, typeId)` via `RunView` (safe on multi-user servers).
   */
  public async LoadUserPreferenceForType(
    userId: string,
    typeId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserNotificationPreferenceEntity | null> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user || !userId || !typeId) {
      return null;
    }
    if (md.ProviderType === 'Network') {
      return this.GetUserPreferenceForType(userId, typeId) ?? null;
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserNotificationPreferenceEntity>(
      {
        EntityName: 'MJ: User Notification Preferences',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND NotificationTypeID='${EscapeSQLString(typeId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadUserPreferenceForType: failed: ${result.ErrorMessage}`);
      return null;
    }
    return result.Results[0] ?? null;
  }

  /**
   * Get a user setting value by key.
   *
   * **Read-after-write semantics**: this consults the in-memory pending-
   * debounced-writes map FIRST. Without that, a `SetSettingDebounced`
   * followed immediately by `GetSetting` would return the old DB-cached
   * value because the debounce timer hasn't fired yet and the entity
   * hasn't been saved. Callers that update a preference and re-render
   * synchronously (e.g. form-variant picker → form reload) depend on
   * this freshness guarantee.
   *
   * A user who cannot read `MJ: User Settings` (a permission-constrained session such as an
   * external magic-link user) gets `undefined` — "not set", so callers fall back to their
   * defaults — instead of a thrown `PermissionConstrainedError`. The denial is logged once.
   *
   * @param settingKey - The setting key to find (e.g., "default-view-setting/Contacts")
   * @returns The setting value string, or undefined if not found
   */
  private pendingSettingMapKey(settingKey: string, contextUser?: UserInfo): string {
    const userId = contextUser?.ID || this._loadedForUserId || this.ProviderToUse?.CurrentUser?.ID || '';
    const normalizedUserId = userId ? NormalizeUUID(userId) : '';
    return `${normalizedUserId}:${settingKey}`;
  }

  public GetSetting(settingKey: string, contextUser?: UserInfo): string | undefined {
    const pending = this._pendingSettings.get(this.pendingSettingMapKey(settingKey, contextUser));
    if (pending !== undefined) return pending.value;
    const setting = this.readIfPermitted('_userSettings', () => this.UserSettings).find((s) => s.Setting === settingKey);
    return setting?.Value ?? undefined;
  }

  /**
   * Get a user setting entity by key.
   *
   * Like {@link GetSetting}, a user who cannot read `MJ: User Settings` (e.g. an external
   * magic-link session) gets `undefined` — "not set" — instead of a thrown
   * `PermissionConstrainedError`; the denial is logged once.
   * @param settingKey - The setting key to find
   * @returns The MJUserSettingEntity, or undefined if not found
   */
  public GetSettingEntity(settingKey: string): MJUserSettingEntity | undefined {
    return this.readIfPermitted('_userSettings', () => this.UserSettings).find((s) => s.Setting === settingKey);
  }

  /**
   * Reads a permission-gated engine property for a LOOKUP whose empty answer is safe
   * ("no such setting", "no notifications"). When the current user lacks read permission
   * on the property's entity, returns `[]` and logs the denial once per property instead
   * of letting `PermissionConstrainedError` escape.
   *
   * Engines are permission-constrained by design for restricted sessions (external
   * magic-link users hold only 'Magic Link Baseline' plus a granted role), so these
   * lookups run at every boot for such users and must not throw.
   *
   * Also used by the read-only display collections whose empty answer is equally safe —
   * {@link UserFavorites}, {@link NotificationPreferences} and {@link NotificationTypes}: no
   * caller treats an empty one as a cue to create records, and their consumers (Home,
   * profile, notification settings, Data Explorer) run inside a restricted session too.
   *
   * Deliberately NOT used by the raw collection getters whose emptiness means "brand-new
   * user" (`UserSettings`, `Workspaces`, `UserApplications`, ...): those keep throwing,
   * because such a caller would otherwise auto-create records for a user who simply cannot
   * see them. Those callers must check {@link IsPermissionConstrained} first.
   */
  private readIfPermitted<E>(propertyName: string, read: () => E[]): E[] {
    if (!this.IsPropertyPermissionConstrained(propertyName)) {
      return read();
    }
    if (!this._permissionNoticesLogged.has(propertyName)) {
      this._permissionNoticesLogged.add(propertyName);
      LogStatus(
        `UserInfoEngine: current user cannot read ${propertyName} (permission-constrained session); treating it as empty.`,
      );
    }
    return [];
  }

  /**
   * Set a user setting by key. Creates a new setting if it doesn't exist.
   * @param settingKey - The setting key (e.g., "default-view-setting/Contacts")
   * @param value - The setting value (string, typically JSON for complex data)
   * @param contextUser - Optional user context for server-side use
   * @returns true if successful, false otherwise
   */
  public async SetSetting(settingKey: string, value: string, contextUser?: UserInfo): Promise<boolean> {
    const md = this.ProviderToUse;
    // `ProviderToUse` falls back to the global `Metadata.Provider`, which is undefined when no
    // provider is configured (a unit-test environment, or after one is torn down). Guard the
    // provider itself and not just `CurrentUser`: `SetSetting` is reachable from the debounced
    // flush timer below, which can outlive its provider, and an unguarded read throws there
    // instead of taking the "no user context" path.
    const userId = contextUser?.ID || md?.CurrentUser?.ID;

    if (!userId) {
      console.error('UserInfoEngine.SetSetting: No user context available');
      return false;
    }

    const isClientSide = md.ProviderType === 'Network';
    if (isClientSide && this._loadedForUserId && !UUIDsEqual(this._loadedForUserId, userId)) {
      console.warn(
        `UserInfoEngine.SetSetting: ignoring write for '${settingKey}' because client cache is loaded for a different user`,
      );
      return false;
    }
    if (isClientSide && IsSharedAnonymousUserID(userId)) {
      return this.setSessionOnlySetting(md, userId, settingKey, value, contextUser);
    }

    try {
      // Try to find existing setting (per-user RunView on server; local cache on client)
      const cachedClientEntity = isClientSide ? this.GetSettingEntity(settingKey) : undefined;
      let setting: MJUserSettingEntity | undefined = isClientSide
        ? cachedClientEntity && (!cachedClientEntity.UserID || UUIDsEqual(cachedClientEntity.UserID, userId))
          ? cachedClientEntity
          : undefined
        : await this.findServerSettingEntity(md, userId, settingKey, contextUser ?? md.CurrentUser);

      if (setting) {
        // Update existing setting
        setting.Value = value;
      } else {
        // Create new setting
        setting = await md.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', contextUser);
        setting.NewRecord();
        setting.UserID = userId;
        setting.Setting = settingKey;
        setting.Value = value;
      }

      let saved = await setting.Save();
      if (!saved && setting.IsSaved) {
        // The cached entity's underlying row no longer exists (deleted from another
        // session/device, or out-of-band) — the UPDATE matched nothing. Recover by
        // recreating the setting instead of failing the write.
        console.warn(`UserInfoEngine.SetSetting: update for '${settingKey}' matched no row — recreating`);
        if (isClientSide) {
          this._userSettings = this._userSettings.filter((s) => !UUIDsEqual(s.ID, setting!.ID));
        }
        setting = await md.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', contextUser);
        setting.NewRecord();
        setting.UserID = userId;
        setting.Setting = settingKey;
        setting.Value = value;
        saved = await setting.Save();
      }
      if (saved) {
        // Only cache in local array on client providers (never populate process-global server cache)
        if (isClientSide && !this._userSettings.some((s) => UUIDsEqual(s.ID, setting!.ID))) {
          this._userSettings.push(setting);
        }
        return true;
      } else {
        console.error('UserInfoEngine.SetSetting: Failed to save:', setting.LatestResult?.CompleteMessage);
        return false;
      }
    } catch (error) {
      console.error('UserInfoEngine.SetSetting: Error:', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /**
   * Sets a setting for the shared anonymous user in this browser session only. Every anonymous
   * magic-link visitor signs in as that one user, so a saved row would be read back by every other
   * visitor (row-level security gives that user no rows for this reason). The setting is held as an
   * unsaved entity in the client cache, and kept across reloads of that cache, so {@link GetSetting}
   * still returns it until the page closes.
   */
  private async setSessionOnlySetting(
    md: IMetadataProvider,
    userId: string,
    settingKey: string,
    value: string,
    contextUser?: UserInfo,
  ): Promise<boolean> {
    let setting = this.GetSettingEntity(settingKey);
    if (!setting) {
      setting = await md.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', contextUser);
      setting.NewRecord();
      setting.UserID = userId;
      setting.Setting = settingKey;
      this._sessionOnlySettings.push(setting);
      this._userSettings.push(setting);
    }
    setting.Value = value;
    return true;
  }

  private async findServerSettingEntity(
    md: IMetadataProvider,
    userId: string,
    settingKey: string,
    effectiveUser: UserInfo | undefined,
  ): Promise<MJUserSettingEntity | undefined> {
    if (!effectiveUser || typeof RunView?.FromMetadataProvider !== 'function') {
      return undefined;
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserSettingEntity>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Setting='${EscapeSQLString(settingKey)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      effectiveUser,
    );
    return result.Success ? result.Results[0] : undefined;
  }

  /**
   * Delete a user setting by key.
   * @param settingKey - The setting key to delete
   * @param contextUser - Optional user context for server-side use
   * @returns true if successful (or setting didn't exist), false on error
   */
  public async DeleteSetting(settingKey: string, contextUser?: UserInfo): Promise<boolean> {
    const md = this.ProviderToUse;
    const isClientSide = md?.ProviderType === 'Network';
    const userId = contextUser?.ID || md?.CurrentUser?.ID;
    const setting = isClientSide
      ? this.GetSettingEntity(settingKey)
      : (md && userId ? await this.findServerSettingEntity(md, userId, settingKey, contextUser ?? md.CurrentUser) : undefined);

    if (!setting) {
      // Setting doesn't exist, consider it a success
      return true;
    }
    if (isClientSide && IsSharedAnonymousUserID(userId)) {
      // A session-only setting (see setSessionOnlySetting) has no row to delete.
      this._userSettings = this._userSettings.filter((s) => s !== setting);
      this._sessionOnlySettings = this._sessionOnlySettings.filter((s) => s !== setting);
      return true;
    }

    try {
      const deleted = await setting.Delete();
      if (deleted) {
        // Remove from client cache
        if (isClientSide) {
          const index = this._userSettings.findIndex((s) => UUIDsEqual(s.ID, setting.ID));
          if (index >= 0) {
            this._userSettings.splice(index, 1);
          }
        }
        return true;
      } else {
        console.error('UserInfoEngine.DeleteSetting: Failed to delete:', setting.LatestResult?.CompleteMessage ?? setting.LatestResult?.Message);
        return false;
      }
    } catch (error) {
      console.error('UserInfoEngine.DeleteSetting: Error:', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  // ========================================================================
  // DEBOUNCED SETTINGS METHODS
  // ========================================================================

  /**
   * Get the current debounce time in milliseconds for SetSettingDebounced calls.
   */
  public get SettingsDebounceMs(): number {
    return this._settingsDebounceMs;
  }

  /**
   * Set the debounce time in milliseconds for SetSettingDebounced calls.
   * When changed, any pending settings are flushed first before the new debounce time takes effect.
   * @param value - The debounce time in milliseconds (minimum 100ms, maximum 10000ms)
   */
  public set SettingsDebounceMs(value: number) {
    const clampedValue = Math.max(100, Math.min(10000, value));
    if (clampedValue !== this._settingsDebounceMs) {
      // Flush any pending settings before changing the debounce time
      this.FlushPendingSettings();
      this._settingsDebounceMs = clampedValue;
    }
  }

  /**
   * Queue a setting update with debouncing. Multiple calls within the debounce period
   * are batched together, with only the last value for each key being saved.
   * The actual database save occurs after the debounce period of inactivity.
   *
   * This is the preferred method for UI components that may update settings frequently
   * (e.g., on every resize, scroll, or input change).
   *
   * @param settingKey - The setting key (e.g., "AI_DASHBOARD_ROOT/ai-models")
   * @param value - The setting value (string, typically JSON for complex data)
   * @param contextUser - Optional user context for server-side use
   */
  public SetSettingDebounced(settingKey: string, value: string, contextUser?: UserInfo): void {
    // Queue the setting update keyed by user + settingKey
    this._pendingSettings.set(this.pendingSettingMapKey(settingKey, contextUser), {
      settingKey,
      value,
      contextUser,
      timestamp: Date.now(),
    });

    // Reset the debounce timer
    if (this._settingsDebounceTimer) {
      clearTimeout(this._settingsDebounceTimer);
    }

    // Fire-and-forget: nothing awaits this timer, so an unhandled rejection here would surface as
    // a process-level error rather than anything a caller can catch. Swallow it into a log so a
    // flush that fails (or fires after the environment it belonged to has gone away) can never
    // take down the host process or fail an unrelated test run.
    this._settingsDebounceTimer = setTimeout(() => {
      this.FlushPendingSettings().catch((err) => {
        console.error('UserInfoEngine: debounced settings flush failed', err);
      });
    }, this._settingsDebounceMs);
  }

  /**
   * Immediately flush all pending debounced settings to the database.
   * Call this when you need to ensure settings are saved (e.g., before navigation).
   * Safe to call multiple times - concurrent calls will wait for the current flush to complete.
   *
   * @returns Promise that resolves when all pending settings have been saved
   */
  public async FlushPendingSettings(): Promise<void> {
    if (this._settingsDebounceTimer) {
      clearTimeout(this._settingsDebounceTimer);
      this._settingsDebounceTimer = null;
    }

    while (this._flushPromise) {
      await this._flushPromise;
    }

    if (this._settingsDebounceTimer) {
      clearTimeout(this._settingsDebounceTimer);
      this._settingsDebounceTimer = null;
    }

    if (this._pendingSettings.size === 0) {
      return;
    }

    const settingsToSave = new Map(this._pendingSettings);
    this._pendingSettings.clear();

    this._flushPromise = this.doFlushSettings(settingsToSave);

    try {
      await this._flushPromise;
    } finally {
      this._flushPromise = null;
    }
  }

  /**
   * Internal method to perform the actual flush of settings.
   * @param settingsToSave - Map of settings to save
   */
  private async doFlushSettings(
    settingsToSave: Map<string, { settingKey: string; value: string; contextUser?: UserInfo; timestamp: number }>,
  ): Promise<void> {
    const savePromises: Promise<boolean>[] = [];

    for (const { settingKey, value, contextUser } of settingsToSave.values()) {
      savePromises.push(this.SetSetting(settingKey, value, contextUser));
    }

    const results = await Promise.all(savePromises);
    const failedCount = results.filter((r) => !r).length;

    if (failedCount > 0) {
      console.warn(`UserInfoEngine.FlushPendingSettings: ${failedCount} of ${results.length} settings failed to save`);
    }
  }

  /**
   * Check if there are any pending debounced settings waiting to be saved.
   */
  public get HasPendingSettings(): boolean {
    return this._pendingSettings.size > 0;
  }

  /**
   * Get the number of pending debounced settings.
   */
  public get PendingSettingsCount(): number {
    return this._pendingSettings.size;
  }

  /**
   * Get unread notifications for the current user
   */
  public get UnreadNotifications(): MJUserNotificationEntity[] {
    return this.UserNotificationsIfPermitted.filter((n) => n.Unread);
  }

  /**
   * The current user's notifications (same filter and order as {@link UserNotifications}),
   * or `[]` when the user cannot read `MJ: User Notifications` — a permission-constrained
   * session such as an external magic-link user. Never throws `PermissionConstrainedError`;
   * the denial is logged once. Use this for badges, counts and lists that should simply
   * show nothing for such users.
   */
  public get UserNotificationsIfPermitted(): MJUserNotificationEntity[] {
    return this.readIfPermitted('_userNotifications', () => this.UserNotifications);
  }

  /**
   * Get the count of unread notifications
   */
  public get UnreadNotificationCount(): number {
    return this.UnreadNotifications.length;
  }

  /**
   * Get all workspaces for the current user.
   * On server (`Database`) providers, workspaces are not cached globally — use {@link LoadWorkspacesForUser}.
   */
  public get Workspaces(): MJWorkspaceEntity[] {
    if (!this._loadedForUserId || this.serverPerUserNotHeld('_workspaces', 'Workspaces')) return [];
    return this.GetConfigData<MJWorkspaceEntity>('_workspaces')
      .filter((w) => UUIDsEqual(w.UserID, this._loadedForUserId));
  }

  /**
   * Returns true when this engine holds client-side (`Network`) cached per-user rows
   * loaded for both `md` and `user` (so explicit-provider calls for another provider or user
   * do not silently return rows cached from `_loadedForProvider`).
   *
   * `md` must also be the provider this engine is actually bound to: `BaseEngine.SetProvider`
   * is first-wins and a same-user `Config` may skip loading. {@link Config} records the bound
   * provider once its load settles; the binding check also covers a read made while a `Config`
   * is still loading. Every cached row came from the bound provider, so any other provider reads
   * its own rows directly.
   */
  private servesCachedRowsFor(md: IMetadataProvider, user: UserInfo): boolean {
    return (
      md.ProviderType === 'Network' &&
      md === this._loadedForProvider &&
      md === this.ProviderToUse &&
      Boolean(this._loadedForUserId) &&
      UUIDsEqual(this._loadedForUserId, user.ID)
    );
  }

  /**
   * Loads all `MJ: Workspaces` rows for a user via a per-user `RunView` (safe on multi-user servers).
   */
  public async LoadWorkspacesForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJWorkspaceEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    if (this.servesCachedRowsFor(md, user)) {
      return this.Workspaces;
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJWorkspaceEntity>(
      {
        EntityName: 'MJ: Workspaces',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadWorkspacesForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /**
   * Get the current user's primary workspace (first one if multiple exist)
   */
  public get CurrentWorkspace(): MJWorkspaceEntity | null {
    const workspaces = this.Workspaces;
    return workspaces.length > 0 ? workspaces[0] : null;
  }

  /**
   * Get all applications enabled for the current user, ordered by sequence, then the
   * application's DefaultSequence, then application name.
   * On server (`Database`) providers, user applications are not cached globally — use {@link LoadUserApplicationsForUser}.
   */
  public get UserApplications(): MJUserApplicationEntity[] {
    if (!this._loadedForUserId || this.serverPerUserNotHeld('_userApplications', 'UserApplications')) return [];
    const defaults = this.applicationDefaultSequences(this.ProviderToUse);
    return this.GetConfigData<MJUserApplicationEntity>('_userApplications')
      .filter((ua) => UUIDsEqual(ua.UserID, this._loadedForUserId))
      .sort((a, b) => this.compareUserApplications(a, b, defaults));
  }

  /**
   * Loads all `MJ: User Applications` rows for a user via a per-user `RunView`, ordered with
   * {@link compareUserApplications} (safe on multi-user servers).
   */
  public async LoadUserApplicationsForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserApplicationEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    if (this.servesCachedRowsFor(md, user)) {
      return this.UserApplications;
    }
    const { Rows } = await this.queryUserApplicationsFromDatabase(md, user, { BypassCache: false });
    return Rows;
  }

  /**
   * Queries one user's `MJ: User Applications` rows directly via `RunView`, reporting whether
   * the read succeeded so server mutators never fall back to creating duplicates on a failed read.
   */
  private async queryUserApplicationsFromDatabase(
    md: IMetadataProvider,
    user: UserInfo,
    options: { BypassCache: boolean },
  ): Promise<{ Success: boolean; Rows: MJUserApplicationEntity[] }> {
    if (typeof RunView?.FromMetadataProvider !== 'function') {
      return { Success: false, Rows: [] };
    }
    try {
      const rv = RunView.FromMetadataProvider(md);
      const result = await rv.RunView<MJUserApplicationEntity>(
        {
          EntityName: 'MJ: User Applications',
          ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
          BypassCache: options.BypassCache,
        },
        user,
      );
      if (!result.Success) {
        LogError(`UserInfoEngine.LoadUserApplicationsForUser: failed: ${result.ErrorMessage}`);
        return { Success: false, Rows: [] };
      }
      const defaults = this.applicationDefaultSequences(md);
      const sorted = [...result.Results].sort((a, b) => this.compareUserApplications(a, b, defaults));
      return { Success: true, Rows: sorted };
    } catch (error) {
      LogError(
        `UserInfoEngine.LoadUserApplicationsForUser: failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { Success: false, Rows: [] };
    }
  }

  /**
   * Reads the target user's `MJ: User Applications` rows for engine mutators: queries the
   * database on server (`Database`) providers and returns the cached `UserApplications` in browsers.
   */
  private async readUserApplicationsFor(
    contextUser?: UserInfo,
  ): Promise<{ Success: boolean; Rows: MJUserApplicationEntity[] }> {
    const md = this.ProviderToUse;
    if (!this.isServerProvider(md)) {
      return { Success: true, Rows: this.UserApplications };
    }
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return { Success: false, Rows: [] };
    }
    return this.queryUserApplicationsFromDatabase(md, user, { BypassCache: true });
  }

  /**
   * Canonical ordering for a user's UserApplication rows: user-owned `Sequence` first,
   * ties broken by the application's `DefaultSequence` (Home ships at -1, so it wins a
   * tie it didn't ask for), then application name as the final stable tie-break.
   * Duplicate Sequences are reachable without user action (new rows default to 0 and
   * `nextUserApplicationSequence` returns 0 for a user with no active rows), so the
   * tie-break must be deliberate rather than incidental.
   */
  private compareUserApplications(
    a: MJUserApplicationEntity,
    b: MJUserApplicationEntity,
    defaults: ReadonlyMap<string, number>,
  ): number {
    if (a.Sequence !== b.Sequence) {
      return a.Sequence - b.Sequence;
    }
    // The application's DefaultSequence from metadata, or the schema default (100) when
    // the application is not found.
    const defaultSequenceDiff =
      (defaults.get(NormalizeUUID(a.ApplicationID)) ?? 100) -
      (defaults.get(NormalizeUUID(b.ApplicationID)) ?? 100);
    if (defaultSequenceDiff !== 0) {
      return defaultSequenceDiff;
    }
    return (a.Application || '').localeCompare(b.Application || '');
  }

  /**
   * Maps each normalized application ID to its `DefaultSequence` from `md.Applications`.
   * Built once per sort so comparisons avoid linear scans and honor the queried catalog.
   */
  private applicationDefaultSequences(md: IMetadataProvider | undefined): Map<string, number> {
    const defaults = new Map<string, number>();
    for (const app of md?.Applications ?? []) {
      if (app.ID) {
        // The schema default is 100 when DefaultSequence is not set on the application.
        defaults.set(NormalizeUUID(app.ID), app.DefaultSequence ?? 100);
      }
    }
    return defaults;
  }

  /**
   * Get all favorites for the current user, ordered by creation date (newest first).
   * Empty (not a thrown `PermissionConstrainedError`) for a session that cannot read them.
   * On server (`Database`) providers, favorites are not cached globally — use {@link LoadUserFavoritesForUser}.
   */
  public get UserFavorites(): MJUserFavoriteEntity[] {
    if (!this._loadedForUserId || this.serverPerUserNotHeld('_userFavorites', 'UserFavorites')) return [];
    return this.readIfPermitted('_userFavorites', () => this.GetConfigData<MJUserFavoriteEntity>('_userFavorites'))
      .filter((f) => UUIDsEqual(f.UserID, this._loadedForUserId))
      .sort((a, b) => new Date(b.Get('__mj_CreatedAt')).getTime() - new Date(a.Get('__mj_CreatedAt')).getTime());
  }

  /**
   * Loads all `MJ: User Favorites` rows for a user via a per-user `RunView`, newest first
   * (safe on multi-user servers).
   */
  public async LoadUserFavoritesForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserFavoriteEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    if (this.servesCachedRowsFor(md, user)) {
      return this.UserFavorites;
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserFavoriteEntity>(
      {
        EntityName: 'MJ: User Favorites',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        OrderBy: '__mj_CreatedAt DESC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine.LoadUserFavoritesForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return [...result.Results].sort((a, b) => this.favoriteCreatedAtMs(b) - this.favoriteCreatedAtMs(a));
  }

  private favoriteCreatedAtMs(favorite: MJUserFavoriteEntity): number {
    const created = favorite.__mj_CreatedAt;
    return created ? new Date(created).getTime() : 0;
  }

  /**
   * Loads a user's most recently accessed records from `MJ: User Record Logs`, newest first.
   *
   * This is a query, not a cache read, and it does not require {@link Config} to have run. Record
   * logs are written on every record open, which makes them a poor fit for an engine cache.
   *
   * @param maxItems - Maximum number of logs to return
   * @param contextUser - The user whose logs to load. Required on the server; on the client it
   *   defaults to the provider's current user.
   * @param provider - The provider to query through; defaults to the engine's provider
   * @returns The logs, newest first; an empty array when there is no user or the query fails
   */
  public async LoadRecentRecordLogs(
    maxItems: number,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserRecordLogEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md.CurrentUser;
    if (!user) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserRecordLogEntity>(
      {
        EntityName: 'MJ: User Record Logs',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        OrderBy: 'LatestAt DESC',
        MaxRows: maxItems,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserInfoEngine: failed to load recent record logs: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  // ========================================================================
  // RAW DATA ACCESSORS (unfiltered, for admin/server scenarios)
  // ========================================================================

  /**
   * Get all notifications in the client-side cache (populated only on `Network` providers).
   * On multi-user server (`Database`) providers this returns `[]` so per-user notifications
   * are never held in shared process-global memory — use {@link LoadNotificationsForUser} instead.
   */
  public get AllNotifications(): MJUserNotificationEntity[] {
    return this.GetConfigData<MJUserNotificationEntity>('_userNotifications');
  }

  /**
   * Get all user applications in the client-side cache (populated only on `Network` providers).
   * On multi-user server (`Database`) providers this returns `[]` — use {@link LoadUserApplicationsForUser}.
   */
  public get AllUserApplications(): MJUserApplicationEntity[] {
    if (this.serverPerUserNotHeld('_userApplications', 'AllUserApplications')) return [];
    return this.GetConfigData<MJUserApplicationEntity>('_userApplications');
  }

  /**
   * Get notifications for a specific user
   * @param userId - The user ID to filter by
   */
  public GetNotificationsForUser(userId: string): MJUserNotificationEntity[] {
    return (this._userNotifications || [])
      .filter((n) => UUIDsEqual(n.UserID, userId))
      .sort((a, b) => new Date(b.Get('__mj_CreatedAt')).getTime() - new Date(a.Get('__mj_CreatedAt')).getTime());
  }

  /**
   * Get user applications for a specific user from the client-side cache.
   * On multi-user server (`Database`) providers this returns `[]` — use {@link LoadUserApplicationsForUser}.
   * @param userId - The user ID to filter by
   */
  public GetUserApplicationsForUser(userId: string): MJUserApplicationEntity[] {
    if (this.serverPerUserNotHeld('_userApplications', 'GetUserApplicationsForUser')) return [];
    const defaults = this.applicationDefaultSequences(this.ProviderToUse);
    return (this._userApplications || [])
      .filter((ua) => UUIDsEqual(ua.UserID, userId))
      .sort((a, b) => this.compareUserApplications(a, b, defaults));
  }

  // ========================================================================
  // UTILITY METHODS
  // ========================================================================

  /**
   * Get a notification by ID
   * @param notificationId - The notification ID to find
   */
  public GetNotificationById(notificationId: string): MJUserNotificationEntity | undefined {
    return this.UserNotifications.find((n) => UUIDsEqual(n.ID, notificationId));
  }

  /**
   * Get a user application by application ID
   * @param applicationId - The application ID to find
   */
  public GetUserApplicationByAppId(applicationId: string): MJUserApplicationEntity | undefined {
    return this.UserApplications.find((ua) => UUIDsEqual(ua.ApplicationID, applicationId));
  }

  /**
   * Get favorites for a specific entity
   * @param entityId - The entity ID to filter by
   */
  public GetFavoritesForEntity(entityId: string): MJUserFavoriteEntity[] {
    return this.UserFavorites.filter((f) => UUIDsEqual(f.EntityID, entityId));
  }

  /**
   * Check if a record is in the user's favorites
   * @param entityId - The entity ID
   * @param recordId - The record ID
   */
  public IsRecordFavorite(entityId: string, recordId: string): boolean {
    return this.UserFavorites.some((f) => UUIDsEqual(f.EntityID, entityId) && UUIDsEqual(f.RecordID, recordId));
  }

  /**
   * Get the user ID this engine was loaded for
   */
  public get LoadedForUserId(): string | null {
    return this._loadedForUserId;
  }

  /**
   * Get the user ID whose client-side sensitive per-user entities (`MJ: User Settings`,
   * `MJ: User Notifications`, `MJ: User Notification Preferences`) last loaded successfully,
   * or `null` if not yet loaded or if the latest load failed.
   */
  public get ClientSensitiveLoadedForUserId(): string | null {
    return this._clientSensitiveLoadedForUserId;
  }

  // ========================================================================
  // ACCESS CHECKING METHODS
  // ========================================================================

  /**
   * Check the user's access status for an application.
   * First checks role-based authorization (ApplicationRole records), then installation status.
   * @param applicationId - The application ID to check
   * @returns The user's access status for this application
   */
  public CheckUserApplicationAccess(applicationId: string): UserApplicationAccessStatus {
    // Step 1: Check role-based authorization first
    if (!this.UserHasApplicationAccess(applicationId)) {
      return 'not_authorized';
    }

    // Step 2: Then check installation status (existing logic)
    const userApp = this.GetUserApplicationByAppId(applicationId);

    if (!userApp) {
      return 'not_installed';
    }

    return userApp.IsActive ? 'installed_active' : 'installed_inactive';
  }

  /**
   * Read-only view of the ApplicationRole catalog. Used by permission providers
   * that need to reason about grants for arbitrary users (not just CurrentUser).
   */
  public get ApplicationRoles(): readonly MJApplicationRoleEntity[] {
    return this._applicationRoles;
  }

  /**
   * Register a custom filter for application access checks. The filter is
   * called by `UserHasApplicationAccess()` after the default global role check.
   * It receives the default result and can override it based on custom logic
   * (e.g., tenant-scoped roles, feature flags, license restrictions).
   *
   * Only one filter can be registered at a time. Calling this again replaces
   * the previous filter. Pass `null` to remove the filter.
   *
   * @example
   * ```typescript
   * // Multi-tenant: scope access to the current tenant's role instead of the global union
   * UserInfoEngine.Instance.RegisterApplicationAccessFilter((appId, defaultAccess, user) => {
   *   const tenantRoleID = user.TenantContext?.roleID;
   *   if (!tenantRoleID) return defaultAccess; // no tenant context — fall back to default
   *   const appRoles = UserInfoEngine.Instance.ApplicationRoles
   *     .filter(ar => UUIDsEqual(ar.ApplicationID, appId));
   *   if (appRoles.length === 0) return true; // open access
   *   return appRoles.some(ar => UUIDsEqual(ar.RoleID, tenantRoleID) && ar.CanAccess);
   * });
   * ```
   */
  public RegisterApplicationAccessFilter(filter: ApplicationAccessFilter | null): void {
    this._applicationAccessFilter = filter;
  }

  /**
   * Register a custom filter for application admin checks. The filter is
   * called by `UserCanAdminApplication()` after the default global role check.
   * It receives the default result and can override it based on custom logic.
   *
   * Only one filter can be registered at a time. Calling this again replaces
   * the previous filter. Pass `null` to remove the filter.
   */
  public RegisterApplicationAdminFilter(filter: ApplicationAdminFilter | null): void {
    this._applicationAdminFilter = filter;
  }

  /**
   * Checks if the current user's roles grant access to the application.
   * If no ApplicationRole records exist for the app, access is open (backwards compatible).
   * If records exist, user must have at least one role with CanAccess=1.
   */
  public UserHasApplicationAccess(applicationId: string): boolean {
    const appRoles = this._applicationRoles.filter(
      ar => UUIDsEqual(ar.ApplicationID, applicationId)
    );

    const md = this.ProviderToUse;
    const user = md.CurrentUser;

    // No role records = open access (backwards compatible)
    if (appRoles.length === 0) {
      // Still call filter — it may want to restrict open-access apps
      if (this._applicationAccessFilter && user) {
        return this._applicationAccessFilter(applicationId, true, user);
      }
      return true;
    }

    // Check if any of the user's roles have CanAccess=1
    if (!user || !user.UserRoles) return false;

    const defaultAccess = user.UserRoles.some(ur =>
      appRoles.some(ar =>
        UUIDsEqual(ar.RoleID, ur.RoleID) && ar.CanAccess
      )
    );

    // Call through registered filter if present
    if (this._applicationAccessFilter) {
      return this._applicationAccessFilter(applicationId, defaultAccess, user);
    }

    return defaultAccess;
  }

  /**
   * Checks if the current user can administer a specific application.
   * Requires an explicit ApplicationRole record with CanAdmin=1.
   */
  public UserCanAdminApplication(applicationId: string): boolean {
    const appRoles = this._applicationRoles.filter(
      ar => UUIDsEqual(ar.ApplicationID, applicationId)
    );

    const md = this.ProviderToUse;
    const user = md.CurrentUser;

    if (appRoles.length === 0) {
      // No admin without explicit grant — but still let filter override
      if (this._applicationAdminFilter && user) {
        return this._applicationAdminFilter(applicationId, false, user);
      }
      return false;
    }

    if (!user || !user.UserRoles) return false;

    const defaultCanAdmin = user.UserRoles.some(ur =>
      appRoles.some(ar =>
        UUIDsEqual(ar.RoleID, ur.RoleID) && ar.CanAdmin
      )
    );

    // Call through registered filter if present
    if (this._applicationAdminFilter) {
      return this._applicationAdminFilter(applicationId, defaultCanAdmin, user);
    }

    return defaultCanAdmin;
  }

  /**
   * Check if an application is inactive in the system metadata.
   * @param applicationId - The application ID to check
   */
  public IsApplicationInactive(applicationId: string): boolean {
    const md = this.ProviderToUse;
    const appInfo = md.Applications.find((a) => UUIDsEqual(a.ID, applicationId));
    return appInfo != null && appInfo.Status !== 'Active';
  }

  /**
   * Get application info by ID from metadata.
   * @param applicationId - The application ID to find
   */
  public GetApplicationInfo(applicationId: string): ApplicationInfo | undefined {
    const md = this.ProviderToUse;
    return md.Applications.find((a) => UUIDsEqual(a.ID, applicationId));
  }

  /**
   * The canonical "apps a NEW user should receive by default" list: **Active** applications flagged
   * `DefaultForNewUser`, in `DefaultSequence` order. This is the SINGLE source of truth for
   * default-app provisioning (bug F2). Previously the filter was re-implemented in several places
   * that drifted — e.g. the JWT new-user path omitted the `Status === 'Active'` check, so an
   * inactive default app could be provisioned there but not via the client self-heal path. All
   * provisioning paths should call this. Callers that need to skip apps a user already has should
   * filter the result by their existing ApplicationIDs.
   *
   * @param md the metadata source whose `Applications` cache to read (an `IMetadataProvider` or the
   *           `Metadata` facade — both expose `Applications`)
   */
  public static GetDefaultApplicationsForNewUser(md: Pick<IMetadataProvider, 'Applications'>): ApplicationInfo[] {
    return md.Applications
      .filter((a) => a.DefaultForNewUser && a.Status === 'Active')
      .sort((a, b) => (a.DefaultSequence ?? 100) - (b.DefaultSequence ?? 100));
  }

  /**
   * Find application info by path or name (case-insensitive).
   * @param pathOrName - The path or name to search for
   */
  public FindApplicationByPathOrName(pathOrName: string): ApplicationInfo | undefined {
    const normalized = pathOrName.trim().toLowerCase();
    const md = this.ProviderToUse;

    // First try path match
    const pathMatch = md.Applications.find((a) => a.Path?.toLowerCase() === normalized);
    if (pathMatch) {
      return pathMatch;
    }

    // Fallback to name match
    return md.Applications.find((a) => a.Name.trim().toLowerCase() === normalized);
  }

  /**
   * Force refresh all user data
   * @param contextUser - Optional user context for server-side use
   */
  public async Refresh(contextUser?: UserInfo): Promise<void> {
    await this.Config(true, contextUser);
  }

  // ========================================================================
  // APPLICATION MANAGEMENT METHODS
  // ========================================================================

  /**
   * Get only the active user applications (IsActive = true)
   */
  public get ActiveUserApplications(): MJUserApplicationEntity[] {
    return this.UserApplications.filter((ua) => ua.IsActive);
  }

  /**
   * Check if user has a specific application installed (has UserApplication record)
   * @param applicationId - The application ID to check
   */
  public HasApplication(applicationId: string): boolean {
    return this.UserApplications.some((ua) => UUIDsEqual(ua.ApplicationID, applicationId));
  }

  /**
   * Check if user has a specific application active (installed AND IsActive = true)
   * @param applicationId - The application ID to check
   */
  public HasActiveApplication(applicationId: string): boolean {
    const userApp = this.GetUserApplicationByAppId(applicationId);
    return userApp != null && userApp.IsActive;
  }

  /**
   * Install an application for the user by creating a UserApplication record.
   * In a browser, the new record is automatically added to the cached UserApplications array.
   * @param applicationId - The application ID to install
   * @param contextUser - Optional user context for server-side use
   * @returns The newly created or existing MJUserApplicationEntity, or null if failed
   */
  public async InstallApplication(applicationId: string, contextUser?: UserInfo): Promise<MJUserApplicationEntity | null> {
    const md = this.ProviderToUse;
    const userId = contextUser?.ID || md?.CurrentUser?.ID;

    if (!userId) {
      console.error('UserInfoEngine.InstallApplication: No user context available');
      return null;
    }

    const isServerSide = this.isServerProvider(md);
    const { Success, Rows } = await this.readUserApplicationsFor(contextUser);
    if (!Success) {
      return null;
    }

    // Check if already installed
    const existingApp = Rows.find((ua) => UUIDsEqual(ua.ApplicationID, applicationId));
    if (existingApp) {
      // If already active, just return it
      if (existingApp.IsActive) {
        return existingApp;
      }
      // If disabled, enable it — with a FRESH sequence. The row keeps its stale
      // Sequence from when it was deactivated (the app-config dialog parks removed
      // apps at 999), and re-activating with that value can collide with another
      // row's Sequence. Duplicate Sequences make value-swap reordering a silent
      // no-op downstream (issue #3027), so re-enabling always appends to the end.
      try {
        // Compute BEFORE flipping IsActive — the sequence comes from the ACTIVE rows'
        // max, and this row's own stale/parked value must not participate.
        existingApp.Sequence = this.nextUserApplicationSequence(Rows);
        existingApp.IsActive = true;
        const saved = await existingApp.Save();
        if (saved) {
          console.log(`UserInfoEngine.InstallApplication: Enabled existing application ${applicationId}`);
          return existingApp;
        } else {
          console.error('UserInfoEngine.InstallApplication: Failed to enable:', existingApp.LatestResult);
          return null;
        }
      } catch (error) {
        console.error('UserInfoEngine.InstallApplication: Error enabling:', error instanceof Error ? error.message : String(error));
        return null;
      }
    }

    // Get the next sequence number (max+1 — a row COUNT can collide with an
    // existing Sequence when the set is sparse, e.g. rows at [0, 1, 3])
    const nextSequence = this.nextUserApplicationSequence(Rows);

    try {
      const userApp = await md.GetEntityObject<MJUserApplicationEntity>('MJ: User Applications', contextUser);
      userApp.NewRecord();
      userApp.UserID = userId;
      userApp.ApplicationID = applicationId;
      userApp.Sequence = nextSequence;
      userApp.IsActive = true;

      const saved = await userApp.Save();
      if (saved) {
        if (!isServerSide) {
          // Add to cached array only when the engine holds per-user rows (not on a Database provider, MJ-127)
          this._userApplications.push(userApp);
        }
        console.log(`UserInfoEngine.InstallApplication: Installed application ${applicationId} for user ${userId}`);
        return userApp;
      } else {
        console.error('UserInfoEngine.InstallApplication: Failed to save:', userApp.LatestResult);
        return null;
      }
    } catch (error) {
      console.error('UserInfoEngine.InstallApplication: Error:', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /**
   * Enable a disabled application for the user (set IsActive = true).
   * @param applicationId - The application ID to enable
   * @param contextUser - Optional user context for server-side use
   * @returns true if successful, false otherwise
   */
  public async EnableApplication(applicationId: string, contextUser?: UserInfo): Promise<boolean> {
    const { Success, Rows } = await this.readUserApplicationsFor(contextUser);
    if (!Success) {
      return false;
    }

    const userApp = Rows.find((ua) => UUIDsEqual(ua.ApplicationID, applicationId));

    if (!userApp) {
      console.warn(`UserInfoEngine.EnableApplication: No UserApplication record found for ${applicationId}`);
      return false;
    }

    if (userApp.IsActive) {
      console.log(`UserInfoEngine.EnableApplication: Application ${applicationId} is already active`);
      return true;
    }

    try {
      // Fresh sequence on re-activation — the row's stale Sequence (e.g. the
      // dialog's 999 park value) can collide with another row's and make
      // value-swap reordering a silent no-op (issue #3027). Append to the end.
      // Compute BEFORE flipping IsActive so this row's own stale value doesn't
      // participate in the active-rows max.
      userApp.Sequence = this.nextUserApplicationSequence(Rows);
      userApp.IsActive = true;
      const saved = await userApp.Save();
      if (saved) {
        console.log(`UserInfoEngine.EnableApplication: Enabled application ${applicationId}`);
        return true;
      } else {
        console.error('UserInfoEngine.EnableApplication: Failed to save:', userApp.LatestResult);
        return false;
      }
    } catch (error) {
      console.error('UserInfoEngine.EnableApplication: Error:', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /**
   * Next Sequence value for the user's UserApplication rows: one past the
   * highest Sequence among ACTIVE rows, so a newly created or re-activated row
   * appends to the end of the visible list without colliding. Inactive rows are
   * excluded — they carry parked values (the app-config dialog uses 999) that
   * would otherwise inflate every subsequent assignment past the park value.
   * Callers re-activating a row must call this BEFORE setting IsActive = true.
   */
  private nextUserApplicationSequence(rows: readonly MJUserApplicationEntity[]): number {
    const activeSequences = rows.filter((ua) => ua.IsActive).map((ua) => ua.Sequence);
    return activeSequences.length > 0 ? Math.max(...activeSequences) + 1 : 0;
  }

  /**
   * Disable an application for the user (set IsActive = false).
   * This does not delete the UserApplication record, just deactivates it.
   * @param applicationId - The application ID to disable
   * @param contextUser - Optional user context for server-side use
   * @returns true if successful, false otherwise
   */
  public async DisableApplication(applicationId: string, contextUser?: UserInfo): Promise<boolean> {
    const { Success, Rows } = await this.readUserApplicationsFor(contextUser);
    if (!Success) {
      return false;
    }

    const userApp = Rows.find((ua) => UUIDsEqual(ua.ApplicationID, applicationId));

    if (!userApp) {
      console.warn(`UserInfoEngine.DisableApplication: No UserApplication record found for ${applicationId}`);
      return false;
    }

    if (!userApp.IsActive) {
      console.log(`UserInfoEngine.DisableApplication: Application ${applicationId} is already disabled`);
      return true;
    }

    try {
      userApp.IsActive = false;
      const saved = await userApp.Save();
      if (saved) {
        console.log(`UserInfoEngine.DisableApplication: Disabled application ${applicationId}`);
        return true;
      } else {
        console.error('UserInfoEngine.DisableApplication: Failed to save:', userApp.LatestResult);
        return false;
      }
    } catch (error) {
      console.error('UserInfoEngine.DisableApplication: Error:', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /**
   * Uninstall an application by deleting the UserApplication record.
   * @param applicationId - The application ID to uninstall
   * @param contextUser - Optional user context for server-side use
   * @returns true if successful, false otherwise
   */
  public async UninstallApplication(applicationId: string, contextUser?: UserInfo): Promise<boolean> {
    const md = this.ProviderToUse;
    const isServerSide = this.isServerProvider(md);
    const { Success, Rows } = await this.readUserApplicationsFor(contextUser);
    if (!Success) {
      return false;
    }

    const userApp = Rows.find((ua) => UUIDsEqual(ua.ApplicationID, applicationId));

    if (!userApp) {
      console.warn(`UserInfoEngine.UninstallApplication: No UserApplication record found for ${applicationId}`);
      return false;
    }

    try {
      const deleted = await userApp.Delete();
      if (deleted) {
        // Remove from cached array only when the engine holds per-user rows (not on a Database provider, MJ-127)
        if (!isServerSide) {
          const index = this._userApplications.findIndex((ua) => UUIDsEqual(ua.ApplicationID, applicationId));
          if (index >= 0) {
            this._userApplications.splice(index, 1);
            // The debounced BaseEngine delete handler stays silent for rows already absent
            // from the array (it can't distinguish "we spliced it" from "never matched the
            // config's Filter"), so the code that spliced must notify observers itself —
            // otherwise DataChange$ consumers (ApplicationManager → app switcher / Home)
            // never learn the app was removed.
            const config = this.Configs.find((c) => c.PropertyName === '_userApplications');
            if (config) {
              this.notifyAlreadyAppliedMutation(config, 'delete', userApp);
            }
          }
        }
        console.log(`UserInfoEngine.UninstallApplication: Uninstalled application ${applicationId}`);
        return true;
      } else {
        console.error('UserInfoEngine.UninstallApplication: Failed to delete:', userApp.LatestResult);
        return false;
      }
    } catch (error) {
      console.error('UserInfoEngine.UninstallApplication: Error:', error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /**
   * Create default UserApplication records for apps marked with DefaultForNewUser=true.
   * This is called automatically when a user has no UserApplication records.
   *
   * This method is safe to call multiple times concurrently - concurrent calls for the same
   * user coalesce onto one in-flight promise while different users run independently, and it
   * skips apps that already have UserApplication records.
   *
   * @param contextUser - Optional user context for server-side use
   * @returns Array of created MJUserApplicationEntity records
   */
  public async CreateDefaultApplications(contextUser?: UserInfo): Promise<MJUserApplicationEntity[]> {
    const md = this.ProviderToUse;
    const userId = contextUser?.ID || md?.CurrentUser?.ID;
    const key = userId ? NormalizeUUID(userId) : '';

    // If already in progress for this user, return the existing promise to prevent duplicate execution
    const existing = this._createDefaultAppsPromises.get(key);
    if (existing) {
      console.log('UserInfoEngine.CreateDefaultApplications: Already in progress, returning existing promise');
      return existing;
    }

    // Create and store the promise per user, then clear it when done
    const promise = this.doCreateDefaultApplications(contextUser);
    this._createDefaultAppsPromises.set(key, promise);

    try {
      return await promise;
    } finally {
      // Clear the promise when done (success or failure)
      if (this._createDefaultAppsPromises.get(key) === promise) {
        this._createDefaultAppsPromises.delete(key);
      }
    }
  }

  /**
   * Checks the database directly for this user's UserApplication records.
   * If the DB has records but our in-memory cache is empty (load failure),
   * repairs the cache and emits a property change so subscribers update.
   * @returns The DB records if repair occurred, empty array otherwise
   */
  private async repairUserApplicationsFromDatabase(userId: string, contextUser?: UserInfo): Promise<MJUserApplicationEntity[]> {
    if (this.isServerProvider()) {
      return [];
    }
    try {
      const rv = new RunView(this.RunViewProviderToUse);
      const dbResult = await rv.RunView<MJUserApplicationEntity>({
        EntityName: 'MJ: User Applications',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
        ResultType: 'entity_object',
        BypassCache: true
      }, contextUser ?? this.ContextUser);

      if (dbResult.Success && dbResult.Results.length > 0) {
        LogStatus(`UserInfoEngine: Repaired _userApplications from database (${dbResult.Results.length} records) — in-memory cache was empty`);
        this._userApplications = dbResult.Results;
        this.emitPropertyChange('_userApplications');
        return dbResult.Results;
      }
    } catch (error) {
      console.error('UserInfoEngine.repairUserApplicationsFromDatabase: DB verification failed:', error instanceof Error ? error.message : String(error));
    }
    return [];
  }

  /**
   * Internal implementation of CreateDefaultApplications.
   * Separated to allow the public method to manage the per-user promise state.
   */
  private async doCreateDefaultApplications(contextUser?: UserInfo): Promise<MJUserApplicationEntity[]> {
    const md = this.ProviderToUse;
    const userId = contextUser?.ID || md?.CurrentUser?.ID;

    if (!userId) {
      console.error('UserInfoEngine.CreateDefaultApplications: No user context available');
      return [];
    }

    const isServerSide = this.isServerProvider(md);
    const { Success, Rows } = await this.readUserApplicationsFor(contextUser);
    if (!Success) {
      return [];
    }

    // Verify against the database on clients before creating — if the in-memory cache is empty
    // due to a load failure (e.g., cache timestamp bug), we'd otherwise attempt to
    // create records that already exist, hitting unique constraint violations.
    if (!isServerSide && Rows.length === 0) {
      const repaired = await this.repairUserApplicationsFromDatabase(userId, contextUser);
      if (repaired.length > 0) {
        return repaired;
      }
    }

    // Get existing UserApplication records for this user to prevent duplicates
    const existingAppIds = new UUIDSet(Rows.map((ua) => ua.ApplicationID));

    // Active apps flagged DefaultForNewUser, in DefaultSequence order (shared source of truth),
    // then exclude apps that already have UserApplication records for this user.
    const defaultApps = UserInfoEngine.GetDefaultApplicationsForNewUser(md).filter((a) => !existingAppIds.Has(a.ID));

    if (defaultApps.length === 0) {
      console.log('UserInfoEngine.CreateDefaultApplications: No new apps to install (all defaults already exist)');
      return [];
    }

    console.log(`UserInfoEngine.CreateDefaultApplications: Found ${defaultApps.length} default apps to install`);

    const createdUserApps: MJUserApplicationEntity[] = [];

    // Calculate starting sequence based on existing apps
    const maxExistingSequence = Rows.reduce((max, ua) => Math.max(max, ua.Sequence), -1);

    // Saves that failed, kept until the database is re-read: the server's own new-user provisioning
    // may have created the same rows a moment earlier (the unique key on UserID + ApplicationID then
    // refuses ours), and that is not an error.
    const failed: Array<{ App: ApplicationInfo; Detail: string }> = [];

    for (const [index, appInfo] of defaultApps.entries()) {
      try {
        const userApp = await md.GetEntityObject<MJUserApplicationEntity>('MJ: User Applications', contextUser);
        userApp.NewRecord();
        userApp.UserID = userId;
        userApp.ApplicationID = appInfo.ID;
        userApp.Sequence = maxExistingSequence + 1 + index;
        userApp.IsActive = true;

        const saved = await userApp.Save();
        if (saved) {
          if (!isServerSide) {
            this._userApplications.push(userApp);
          }
          createdUserApps.push(userApp);
          console.log(`UserInfoEngine.CreateDefaultApplications: Created UserApplication for ${appInfo.Name}`);
        } else {
          failed.push({ App: appInfo, Detail: userApp.LatestResult?.CompleteMessage ?? 'unknown error' });
        }
      } catch (error) {
        failed.push({ App: appInfo, Detail: error instanceof Error ? error.message : String(error) });
      }
    }

    if (failed.length > 0) {
      createdUserApps.push(...(await this.reconcileFailedDefaultApplications(userId, failed, contextUser)));
    }

    return createdUserApps;
  }

  /**
   * After some default-app saves failed, re-reads the user's rows from the database (bypassing the
   * cache) and keeps the ones that now exist — created by the server's new-user provisioning in the
   * same window. Only an app that is still missing is reported as an error.
   *
   * @returns The database rows that stand in for the failed saves.
   */
  private async reconcileFailedDefaultApplications(
    userId: string,
    failed: ReadonlyArray<{ App: ApplicationInfo; Detail: string }>,
    contextUser?: UserInfo,
  ): Promise<MJUserApplicationEntity[]> {
    const md = this.ProviderToUse;
    const isServerSide = this.isServerProvider(md);
    let existing: MJUserApplicationEntity[] = [];
    try {
      const rv = isServerSide ? RunView.FromMetadataProvider(md) : new RunView(this.RunViewProviderToUse);
      const result = await rv.RunView<MJUserApplicationEntity>({
        EntityName: 'MJ: User Applications',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
        ResultType: 'entity_object',
        BypassCache: true
      }, contextUser ?? (isServerSide ? md?.CurrentUser : this.ContextUser));
      existing = result.Success ? result.Results : [];
    } catch (error) {
      console.error('UserInfoEngine.CreateDefaultApplications: re-reading UserApplications failed:', error instanceof Error ? error.message : String(error));
    }

    const existingByApp = IndexByUUID(existing, (ua) => ua.ApplicationID);
    const cachedIds = isServerSide ? new UUIDSet() : new UUIDSet(this._userApplications.map((ua) => ua.ID));
    const recovered: MJUserApplicationEntity[] = [];
    for (const { App, Detail } of failed) {
      const row = existingByApp.Get(App.ID);
      if (!row) {
        console.error(`UserInfoEngine.CreateDefaultApplications: Failed to create for ${App.Name}: ${Detail}`);
        continue;
      }
      if (!isServerSide && !cachedIds.Has(row.ID)) {
        this._userApplications.push(row);
        cachedIds.Add(row.ID);
      }
      recovered.push(row);
      LogStatus(`UserInfoEngine.CreateDefaultApplications: ${App.Name} was already created for this user (by the server); keeping that row`);
    }
    return recovered;
  }

  /**
   * Get all notification preferences for the current user.
   * Empty (not a thrown `PermissionConstrainedError`) for a session that cannot read them.
   * On server (`Database`) providers, preferences are not cached globally — use {@link LoadNotificationPreferencesForUser} or {@link LoadUserPreferenceForType}.
   */
  public get NotificationPreferences(): MJUserNotificationPreferenceEntity[] {
    if (!this._loadedForUserId) return [];
    return this.readIfPermitted(
      '_userNotificationPreferences',
      () => this.readSensitiveData<MJUserNotificationPreferenceEntity>('_userNotificationPreferences', 'MJ: User Notification Preferences'),
    ).filter((p) => UUIDsEqual(p.UserID, this._loadedForUserId));
  }

  public GetUserPreferenceForType(userId: string, typeId: string): MJUserNotificationPreferenceEntity | undefined {
    return (this._userNotificationPreferences || []).find((p) => UUIDsEqual(p.UserID, userId) && UUIDsEqual(p.NotificationTypeID, typeId));
  }

  /**
   * Get current user's preference for a specific notification type
   */
  public GetCurrentUserPreferenceForType(typeId: string): MJUserNotificationPreferenceEntity | undefined {
    if (!this._loadedForUserId) return undefined;
    return this.GetUserPreferenceForType(this._loadedForUserId, typeId);
  }

  /**
   * Get all notification types.
   * Notification types are global (not user-specific) and define the available notification categories.
   * Empty (not a thrown `PermissionConstrainedError`) for a session that cannot read them.
   */
  public get NotificationTypes(): MJUserNotificationTypeEntity[] {
    return this.readIfPermitted('_notificationTypes', () => this.GetConfigData<MJUserNotificationTypeEntity>('_notificationTypes'));
  }
}
