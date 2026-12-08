import {
  BaseEngine,
  BaseEntity,
  BaseEntityEvent,
  IMetadataProvider,
  LogError,
  PermissionConstrainedError,
  RunView,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { Observable } from 'rxjs';

import {
  MJUserRoutineEntity,
  MJUserRoutineRecipientEntity,
  MJUserRoutineRunEntity,
} from '../generated/entity_subclasses';

/** Client-side cap applied by the {@link UserRoutineEngine.RecentRuns} getter. */
const RECENT_RUNS_CAP = 500;

type RoutinePropertyName = '_routines' | '_recipients' | '_runs';

/**
 * UserRoutineEngine provides centralized, cached access to the current user's
 * User Routines ("MJ: User Routines"), their notification recipients, and their
 * recent runs. It is the single data source the User Routines UI widgets consume —
 * components should NOT issue ad-hoc RunViews for data this engine already caches.
 *
 * Unlike {@link UserInfoEngine} this engine is NOT auto-configured at startup —
 * routines are a lazily-entered surface, so every consumer calls
 * `await UserRoutineEngine.Instance.Config(false, user, provider)` on entry
 * (a no-op once loaded).
 *
 * Because all three routine entities are Phase 1 native-RLS-enforced sensitive
 * entities, they are NEVER loaded into process-global server memory via
 * `BaseEnginePropertyConfig`:
 * - On client (`Network`) providers, {@link Config} loads the signed-in user's
 *   rows in a single batched `RunViews` call and maintains them reactively via
 *   `BaseEntity` events (`Routines$`, `Recipients$`, `Runs$`).
 * - On server (`Database`) providers, {@link Config} does not populate shared
 *   process-global arrays; callers use {@link LoadRoutinesForUser},
 *   {@link LoadRecipientsForRoutine}, and {@link LoadRunsForRoutine} with an
 *   explicit `contextUser` so native DB RLS enforces per-user isolation.
 */
export class UserRoutineEngine extends BaseEngine<UserRoutineEngine> {
  /**
   * Returns the global instance of the class. This is a singleton class, so there is
   * only one instance of it in the application. Do not directly create new instances
   * of it, always use this method (or `GetProviderInstance` for non-default providers).
   */
  public static get Instance(): UserRoutineEngine {
    return super.getInstance<UserRoutineEngine>();
  }

  // Private storage for client-side entity data (never populated on multi-user servers)
  private _routines: MJUserRoutineEntity[] = [];
  private _recipients: MJUserRoutineRecipientEntity[] = [];
  private _runs: MJUserRoutineRunEntity[] = [];

  // Track the user ID and UserInfo we loaded client data for
  private _loadedForUserId: string | null = null;
  private _loadedUser: UserInfo | undefined = undefined;
  private _sensitivePermissionDenied: Set<string> = new Set();

  /**
   * Configures the engine for the current user on client (`Network`) providers.
   * On server (`Database`) providers, clears shared arrays and returns without
   * populating process-global state (use {@link LoadRoutinesForUser} instead).
   *
   * @param forceRefresh - If true, forces a refresh from the server even if data is cached
   * @param contextUser - The user context (required for server-side, auto-detected on client)
   * @param provider - Optional custom metadata provider
   */
  public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
    const md = provider ?? this.ProviderToUse;
    const userId = contextUser?.ID || md?.CurrentUser?.ID;

    if (!md || !userId) {
      console.warn('UserRoutineEngine: No user context available, skipping configuration');
      return;
    }

    if (md.ProviderType !== 'Network') {
      this.clearClientCaches();
      this.SetProvider(md);
      return;
    }

    const userChanged = Boolean(this._loadedForUserId && !UUIDsEqual(this._loadedForUserId, userId));
    const shouldRefresh = Boolean(forceRefresh || userChanged);
    if (!shouldRefresh && this.Loaded && this._loadedForUserId && UUIDsEqual(this._loadedForUserId, userId)) {
      return;
    }

    // Register provider + BaseEntity event listener with zero process-global entity configs
    await super.Load([], provider, shouldRefresh, contextUser);
    await this.loadClientRoutineEntities(md, userId, contextUser ?? md.CurrentUser, shouldRefresh);
  }

  public override IsPropertyPermissionConstrained(propertyName: string): boolean {
    return this._sensitivePermissionDenied.has(propertyName) || super.IsPropertyPermissionConstrained(propertyName);
  }

  private clearClientCaches(): void {
    this._routines = [];
    this._recipients = [];
    this._runs = [];
    this._loadedForUserId = null;
    this._loadedUser = undefined;
    this._sensitivePermissionDenied.clear();
  }

  private async loadClientRoutineEntities(
    md: IMetadataProvider,
    userId: string,
    effectiveUser: UserInfo | undefined,
    forceRefresh: boolean,
  ): Promise<void> {
    if (this._loadedForUserId && !UUIDsEqual(this._loadedForUserId, userId)) {
      this._loadedForUserId = null;
      this.assignArray('_routines', []);
      this.assignArray('_recipients', []);
      this.assignArray('_runs', []);
    }

    if (typeof RunView?.FromMetadataProvider !== 'function') {
      this._loadedForUserId = userId;
      this._loadedUser = effectiveUser;
      return;
    }
    const rv = RunView.FromMetadataProvider(md);
    if (typeof rv?.RunViews !== 'function') {
      this._loadedForUserId = userId;
      this._loadedUser = effectiveUser;
      return;
    }

    this._sensitivePermissionDenied.clear();
    const specs: Array<{ entityName: string; propName: RoutinePropertyName; extraFilter?: string }> = [
      { entityName: 'MJ: User Routines', propName: '_routines', extraFilter: `UserID='${EscapeSQLString(userId)}'` },
      { entityName: 'MJ: User Routine Recipients', propName: '_recipients' },
      { entityName: 'MJ: User Routine Runs', propName: '_runs' },
    ];

    const viewsToRun: RunViewParams[] = [];
    const propsToPopulate: RoutinePropertyName[] = [];
    for (const spec of specs) {
      if (this.isClientReadDenied(md, spec.entityName, effectiveUser)) {
        this._sensitivePermissionDenied.add(spec.propName);
        this.assignArray(spec.propName, []);
      } else {
        viewsToRun.push({
          EntityName: spec.entityName,
          ...(spec.extraFilter ? { ExtraFilter: spec.extraFilter } : {}),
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
          this.assignArray(propName, res.Results ?? []);
        } else {
          allSucceeded = false;
          LogError(`UserRoutineEngine: failed to load ${viewsToRun[i].EntityName}: ${res?.ErrorMessage ?? 'unknown error'}`);
        }
      }
    }

    if (allSucceeded) {
      this._loadedForUserId = userId;
      this._loadedUser = effectiveUser;
    } else {
      this._loadedForUserId = null;
      this._loadedUser = effectiveUser;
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

  private assignArray(propName: RoutinePropertyName, rows: unknown[]): void {
    if (propName === '_routines') {
      this._routines = rows as MJUserRoutineEntity[];
    } else if (propName === '_recipients') {
      this._recipients = rows as MJUserRoutineRecipientEntity[];
    } else {
      this._runs = rows as MJUserRoutineRunEntity[];
    }
    if (typeof this.emitPropertyChange === 'function') {
      this.emitPropertyChange(propName);
    }
  }

  private readRoutineData<E>(propName: RoutinePropertyName, entityName: string): E[] {
    if (this._sensitivePermissionDenied.has(propName)) {
      throw new PermissionConstrainedError(this.constructor.name, [entityName]);
    }
    return this.GetConfigData<E>(propName);
  }

  /**
   * Maintains client-side routine arrays in place on `BaseEntity` save/delete and refreshes on
   * `remote-invalidate` without caching anything on multi-user servers.
   */
  protected override async HandleIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
    if (this.ProviderToUse?.ProviderType !== 'Network' || !this._loadedForUserId) {
      return true;
    }

    if (event.type === 'remote-invalidate') {
      const payload = event.payload as { entityName?: string } | undefined;
      const entityName = event.entityName ?? payload?.entityName;
      const target = this.resolvePropertyForEntity(entityName);
      if (target && !this._sensitivePermissionDenied.has(target.propName)) {
        await this.refreshSingleClientEntity(target.entityName, target.propName);
      }
      return true;
    }

    if (event.type === 'save' || event.type === 'delete') {
      const target = this.resolvePropertyForEntity(event.baseEntity?.EntityInfo?.Name);
      if (target && !this._sensitivePermissionDenied.has(target.propName)) {
        this.applyClientMutation(target.propName, event.type, event.baseEntity);
      }
    }
    return true;
  }

  private resolvePropertyForEntity(entityName: string | undefined): { entityName: string; propName: RoutinePropertyName } | null {
    const normalized = entityName?.trim().toLowerCase();
    if (normalized === 'mj: user routines') {
      return { entityName: 'MJ: User Routines', propName: '_routines' };
    }
    if (normalized === 'mj: user routine recipients') {
      return { entityName: 'MJ: User Routine Recipients', propName: '_recipients' };
    }
    if (normalized === 'mj: user routine runs') {
      return { entityName: 'MJ: User Routine Runs', propName: '_runs' };
    }
    return null;
  }

  private applyClientMutation(propName: RoutinePropertyName, eventType: 'save' | 'delete', entity: BaseEntity): void {
    const recordId = Reflect.get(entity, 'ID') as string | undefined;
    if (!recordId) {
      return;
    }
    if (propName === '_routines') {
      const recordUserId = Reflect.get(entity, 'UserID') as string | undefined;
      if (recordUserId && this._loadedForUserId && !UUIDsEqual(recordUserId, this._loadedForUserId)) {
        return;
      }
    }
    const list = this.getArray(propName);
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

  private getArray(propName: RoutinePropertyName): Array<{ ID: string }> {
    if (propName === '_routines') return this._routines;
    if (propName === '_recipients') return this._recipients;
    return this._runs;
  }

  private async refreshSingleClientEntity(entityName: string, propName: RoutinePropertyName): Promise<void> {
    const md = this.ProviderToUse;
    const userId = this._loadedForUserId;
    if (!md || !userId || typeof RunView?.FromMetadataProvider !== 'function') {
      return;
    }
    const rv = RunView.FromMetadataProvider(md);
    const extraFilter = propName === '_routines' ? `UserID='${EscapeSQLString(userId)}'` : undefined;
    const result = await rv.RunView(
      {
        EntityName: entityName,
        ...(extraFilter ? { ExtraFilter: extraFilter } : {}),
        ResultType: 'entity_object',
        BypassCache: true,
      },
      this._loadedUser ?? md.CurrentUser,
    );
    if (result.Success) {
      this.assignArray(propName, result.Results ?? []);
    }
  }

  // ========================================================================
  // SERVER-SAFE PER-USER ASYNC LOADERS
  // ========================================================================

  /** Loads `MJ: User Routines` for the given user via a per-user `RunView` (safe on multi-user servers). */
  public async LoadRoutinesForUser(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserRoutineEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserRoutineEntity>(
      {
        EntityName: 'MJ: User Routines',
        ExtraFilter: `UserID='${EscapeSQLString(user.ID)}'`,
        OrderBy: 'Name ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserRoutineEngine.LoadRoutinesForUser: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /** Loads `MJ: User Routine Recipients` for a routine via `RunView` under `contextUser` (safe on multi-user servers). */
  public async LoadRecipientsForRoutine(
    routineId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<MJUserRoutineRecipientEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user || !routineId) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserRoutineRecipientEntity>(
      {
        EntityName: 'MJ: User Routine Recipients',
        ExtraFilter: `RoutineID='${EscapeSQLString(routineId)}'`,
        OrderBy: 'Sequence ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserRoutineEngine.LoadRecipientsForRoutine: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  /** Loads `MJ: User Routine Runs` for a routine via `RunView` under `contextUser` (safe on multi-user servers). */
  public async LoadRunsForRoutine(
    routineId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    maxRuns?: number,
  ): Promise<MJUserRoutineRunEntity[]> {
    const md = provider ?? this.ProviderToUse;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user || !routineId) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(md);
    const result = await rv.RunView<MJUserRoutineRunEntity>(
      {
        EntityName: 'MJ: User Routine Runs',
        ExtraFilter: `RoutineID='${EscapeSQLString(routineId)}'`,
        OrderBy: 'StartedAt DESC',
        ...(maxRuns != null && maxRuns > 0 ? { MaxRows: maxRuns } : {}),
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) {
      LogError(`UserRoutineEngine.LoadRunsForRoutine: failed: ${result.ErrorMessage}`);
      return [];
    }
    return result.Results;
  }

  // ========================================================================
  // OBSERVABLE ACCESSORS
  // ========================================================================

  /**
   * Observable stream of the client routines cache. Emits the current array on
   * subscribe and re-emits on save / delete / remote-invalidate / refresh.
   */
  public get Routines$(): Observable<MJUserRoutineEntity[]> {
    return this.ObserveProperty<MJUserRoutineEntity>('_routines');
  }

  /** Observable stream of the client recipients cache. */
  public get Recipients$(): Observable<MJUserRoutineRecipientEntity[]> {
    return this.ObserveProperty<MJUserRoutineRecipientEntity>('_recipients');
  }

  /** Observable stream of the client runs cache. */
  public get Runs$(): Observable<MJUserRoutineRunEntity[]> {
    return this.ObserveProperty<MJUserRoutineRunEntity>('_runs');
  }

  // ========================================================================
  // PUBLIC ACCESSORS (per-user filtered client cache)
  // ========================================================================

  /** The loaded user's routines, sorted by name. */
  public get Routines(): MJUserRoutineEntity[] {
    if (!this._loadedForUserId) return [];
    return this.readRoutineData<MJUserRoutineEntity>('_routines', 'MJ: User Routines')
      .filter((r) => UUIDsEqual(r.UserID, this._loadedForUserId))
      .sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
  }

  /** All recipients across the loaded user's routines. */
  public get Recipients(): MJUserRoutineRecipientEntity[] {
    const routineIds = this.loadedRoutineIdSet();
    return this.readRoutineData<MJUserRoutineRecipientEntity>('_recipients', 'MJ: User Routine Recipients').filter((r) =>
      routineIds.has(NormalizeUUID(r.RoutineID)),
    );
  }

  /**
   * Recent runs across the loaded user's routines, most recent first (capped at
   * {@link RECENT_RUNS_CAP} rows client-side).
   */
  public get RecentRuns(): MJUserRoutineRunEntity[] {
    const routineIds = this.loadedRoutineIdSet();
    return this.readRoutineData<MJUserRoutineRunEntity>('_runs', 'MJ: User Routine Runs')
      .filter((r) => routineIds.has(NormalizeUUID(r.RoutineID)))
      .sort((a, b) => new Date(b.StartedAt).getTime() - new Date(a.StartedAt).getTime())
      .slice(0, RECENT_RUNS_CAP);
  }

  // ========================================================================
  // CONVENIENCE METHODS
  // ========================================================================

  /** A routine by ID (loaded user's routines only). */
  public GetRoutineByID(routineId: string): MJUserRoutineEntity | undefined {
    return this.Routines.find((r) => UUIDsEqual(r.ID, routineId));
  }

  /** Runs for one routine, most recent first. */
  public RunsForRoutine(routineId: string, maxRuns?: number): MJUserRoutineRunEntity[] {
    const runs = this.readRoutineData<MJUserRoutineRunEntity>('_runs', 'MJ: User Routine Runs')
      .filter((r) => UUIDsEqual(r.RoutineID, routineId))
      .sort((a, b) => new Date(b.StartedAt).getTime() - new Date(a.StartedAt).getTime());
    return maxRuns != null && maxRuns > 0 ? runs.slice(0, maxRuns) : runs;
  }

  /** Recipients for one routine, in Sequence order. */
  public RecipientsForRoutine(routineId: string): MJUserRoutineRecipientEntity[] {
    return this.readRoutineData<MJUserRoutineRecipientEntity>('_recipients', 'MJ: User Routine Recipients')
      .filter((r) => UUIDsEqual(r.RoutineID, routineId))
      .sort((a, b) => a.Sequence - b.Sequence);
  }

  /** Routines for an arbitrary user from the local client cache (on servers use {@link LoadRoutinesForUser}). */
  public GetRoutinesForUser(userId: string): MJUserRoutineEntity[] {
    return (this._routines || [])
      .filter((r) => UUIDsEqual(r.UserID, userId))
      .sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
  }

  /** The user ID this engine was loaded for. */
  public get LoadedForUserId(): string | null {
    return this._loadedForUserId;
  }

  /**
   * Force-refreshes client cached data from the server.
   */
  public async Refresh(contextUser?: UserInfo): Promise<void> {
    await this.Config(true, contextUser);
  }

  private loadedRoutineIdSet(): Set<string> {
    return new Set(this.Routines.map((r) => NormalizeUUID(r.ID)));
  }
}
