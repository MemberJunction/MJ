import { Injectable } from '@angular/core';
import { IMetadataProvider, Metadata, RunView, CompositeKey, LogError, EntityRecordNameInput, IsSharedAnonymousUserID } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { MJUserRecordLogEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { BehaviorSubject, Observable } from 'rxjs';
import { ResourceTypeForEntity } from './recent-resource-type';

/**
 * Represents a recently accessed resource
 */
export interface RecentAccessItem {
  id: string;
  entityId: string;
  entityName: string;
  recordId: string;
  recordName?: string;
  latestAt: Date;
  totalCount: number;
  /** Resource type for special handling (record, view, dashboard, artifact) */
  resourceType: 'record' | 'view' | 'dashboard' | 'artifact' | 'report';
}

/**
 * Service for tracking and retrieving recently accessed resources.
 * Uses the User Record Logs entity to persist access history.
 */
/**
 * Multi-provider note: callers under a non-default provider should set
 * `service.Provider = component.ProviderToUse` before invoking any methods.
 */
@Injectable({
  providedIn: 'root'
})
export class RecentAccessService {
  private static readonly _globalStoreKey = '___SINGLETON__RecentAccessService';
  private _recentItems$ = new BehaviorSubject<RecentAccessItem[]>([]);
  private _isLoading$ = new BehaviorSubject<boolean>(false);
  private _isLoaded = false;

  private _provider: IMetadataProvider | null = null;
  public get Provider(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
  }

  constructor() {
    const g = GetGlobalObjectStore()!;
    if (g[RecentAccessService._globalStoreKey]) {
      return g[RecentAccessService._globalStoreKey] as RecentAccessService;
    }
    g[RecentAccessService._globalStoreKey] = this;
  }

  public static get Instance(): RecentAccessService {
    return GetGlobalObjectStore()![RecentAccessService._globalStoreKey] as RecentAccessService;
  }

  /**
   * Observable of recent access items, sorted by most recent first
   */
  public get RecentItems(): Observable<RecentAccessItem[]> {
    return this._recentItems$.asObservable();
  }

  /**
   * Current value of recent items
   */
  public get RecentItemsValue(): RecentAccessItem[] {
    return this._recentItems$.value;
  }

  /**
   * Observable loading state
   */
  public get IsLoading(): Observable<boolean> {
    return this._isLoading$.asObservable();
  }

  /**
   * Logs access to a record. Creates or updates the User Record Log entry.
   * This is a fire-and-forget operation - errors are logged but don't interrupt the user.
   *
   * @param entityName - The name of the entity being accessed
   * @param recordId - The record ID (single value or CompositeKey string)
   * @param resourceType - The type of resource being accessed
   */
  public async LogAccess(
    entityName: string,
    recordId: string | CompositeKey,
    resourceType: 'record' | 'view' | 'dashboard' | 'artifact' | 'report' = 'record'
  ): Promise<void> {
    try {
      const md = this.Provider;
      // Every anonymous magic-link visitor signs in as one shared user, whose log rows would be
      // read back by every other visitor; such a session keeps no access log.
      if (IsSharedAnonymousUserID(md.CurrentUser?.ID)) {
        return;
      }
      const entityInfo = md.Entities.find(e => e.Name === entityName);
      if (!entityInfo) {
        console.warn(`RecentAccessService: Entity "${entityName}" not found in metadata`);
        return;
      }

      // Skip logging when the current user's roles do not grant Create/Update on MJ: User Record Logs
      const logEntityInfo = md.Entities.find(e => e.Name === 'MJ: User Record Logs');
      const logPerms = logEntityInfo?.GetUserPermisions(md.CurrentUser);
      if (logPerms && !logPerms.CanCreate && !logPerms.CanUpdate) {
        return;
      }

      // Persist the key in the compact CompositeKey segment form — the bare value for a single-column
      // primary key (so existing rows and lookups are unchanged), "F1|v1||F2|v2" for a composite one.
      // That is the form CompositeKey.FromURLSegment reads back; the previous Values(',') dropped
      // the field names, so a composite key written here could never be re-opened.
      const recordIdString = recordId instanceof CompositeKey
        ? recordId.ToCompactURLSegment()
        : recordId;

      // Check if we already have a log entry for this user/entity/record combination
      const rv = RunView.FromMetadataProvider(this.Provider);
      const existingResult = await rv.RunView<MJUserRecordLogEntity>({
        EntityName: 'MJ: User Record Logs',
        ExtraFilter: `UserID='${md.CurrentUser.ID}' AND EntityID='${entityInfo.ID}' AND RecordID='${recordIdString}'`,
        ResultType: 'entity_object',
        MaxRows: 1,
        SkipTotalRowCount: true
      });

      if (!existingResult.Success) {
        console.error('RecentAccessService: Failed to check existing log', existingResult.ErrorMessage);
        return;
      }

      if (existingResult.Results && existingResult.Results.length > 0) {
        if (logPerms && !logPerms.CanUpdate) {
          return;
        }
        // Update existing entry
        const existing = existingResult.Results[0];
        existing.LatestAt = new Date();
        existing.TotalCount = (existing.TotalCount || 0) + 1;

        const saveResult = await existing.Save();
        if (!saveResult) {
          console.error('RecentAccessService: Failed to update log entry', existing.LatestResult?.CompleteMessage || '');
        }
      } else {
        if (logPerms && !logPerms.CanCreate) {
          return;
        }
        // Create new entry
        const newLog = await md.GetEntityObject<MJUserRecordLogEntity>('MJ: User Record Logs', md.CurrentUser);
        newLog.UserID = md.CurrentUser.ID;
        newLog.EntityID = entityInfo.ID;
        newLog.RecordID = recordIdString;
        // EarliestAt and LatestAt have default values of getdate() in the DB
        // TotalCount defaults to 0, so we set it to 1
        newLog.TotalCount = 1;

        const saveResult = await newLog.Save();
        if (!saveResult) {
          console.error('RecentAccessService: Failed to create log entry', newLog.LatestResult?.CompleteMessage || '');
        }
      }

      // Refresh the recent items list in background
      this.RefreshRecentItems();
    } catch (error) {
      // Don't throw - this is non-critical functionality
      console.error('RecentAccessService: Error logging access', error);
    }
  }

  /** @deprecated Use {@link LogAccess}. */
  public async logAccess(
    entityName: string,
    recordId: string | CompositeKey,
    resourceType: 'record' | 'view' | 'dashboard' | 'artifact' | 'report' = 'record'
  ): Promise<void> {
    return this.LogAccess(entityName, recordId, resourceType);
  }

  /**
   * Loads recent access items for the current user from `MJ: User Record Logs`.
   * @param maxItems - Maximum number of items to return (default 15)
   * @param forceRefresh - Force refresh even if already loaded
   */
  public async LoadRecentItems(maxItems: number = 15, forceRefresh: boolean = false): Promise<RecentAccessItem[]> {
    if (this._isLoaded && !forceRefresh) {
      return this._recentItems$.value;
    }

    try {
      this._isLoading$.next(true);

      const md = this.Provider;

      const userRecordLogs = await UserInfoEngine.Instance.LoadRecentRecordLogs(maxItems, md.CurrentUser, md);

      const items: RecentAccessItem[] = [];

      for (const log of userRecordLogs) {
        const entityInfo = md.EntityByID(log.EntityID);
        if (!entityInfo) continue;

        // Determine resource type based on entity name
        const resourceType = this.determineResourceType(entityInfo.Name);

        items.push({
          id: log.ID,
          entityId: log.EntityID,
          entityName: entityInfo.Name,
          recordId: log.RecordID,
          latestAt: log.LatestAt,
          totalCount: log.TotalCount,
          resourceType
        });
      }

      // Batch-resolve record names for all items
      await this.resolveRecordNames(items, md);

      this._recentItems$.next(items);
      this._isLoaded = true;

      return items;
    } catch (error) {
      LogError('RecentAccessService: Error loading recent items', undefined, error);
      return [];
    } finally {
      this._isLoading$.next(false);
    }
  }

  /** @deprecated Use {@link LoadRecentItems}. */
  public async loadRecentItems(maxItems: number = 15, forceRefresh: boolean = false): Promise<RecentAccessItem[]> {
    return this.LoadRecentItems(maxItems, forceRefresh);
  }

  /**
   * Refresh recent items in background
   */
  public async RefreshRecentItems(): Promise<void> {
    await this.LoadRecentItems(15, true);
  }

  /** @deprecated Use {@link RefreshRecentItems}. */
  public async refreshRecentItems(): Promise<void> {
    return this.RefreshRecentItems();
  }

  /**
   * Batch-resolve record names for a list of recent access items using GetEntityRecordNames().
   * Mutates the items in-place to set recordName where resolved.
   */
  private async resolveRecordNames(items: RecentAccessItem[], md: IMetadataProvider): Promise<void> {
    const nameInputs: EntityRecordNameInput[] = [];
    const indexMap = new Map<string, number>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const compositeKey = this.buildCompositeKeyForRecord(item.entityName, item.recordId, md);
      if (!compositeKey) continue;

      nameInputs.push({ EntityName: item.entityName, CompositeKey: compositeKey });
      indexMap.set(`${item.entityName}||${compositeKey.ToConcatenatedString()}`, i);
    }

    if (nameInputs.length === 0) return;

    try {
      const nameResults = await md.GetEntityRecordNames(nameInputs);
      for (const result of nameResults) {
        if (result.Success && result.RecordName) {
          const key = `${result.EntityName}||${result.CompositeKey.ToConcatenatedString()}`;
          const index = indexMap.get(key);
          if (index !== undefined) {
            items[index].recordName = result.RecordName;
          }
        }
      }
    } catch (error) {
      console.warn('RecentAccessService: Failed to resolve record names', error);
    }
  }

  /**
   * Build a CompositeKey for a record. RecordID may be stored as either:
   * - Concatenated format: "FieldName|Value" or "Field1|Val1||Field2|Val2"
   * - Plain value: just the raw value (e.g. a GUID)
   * Detects the format and constructs the key accordingly.
   */
  private buildCompositeKeyForRecord(entityName: string, recordId: string, md: IMetadataProvider): CompositeKey | null {
    if (!recordId) return null;

    // If recordId contains '|', it's in concatenated format
    if (recordId.includes('|')) {
      try {
        const compositeKey = new CompositeKey();
        compositeKey.LoadFromConcatenatedString(recordId);
        if (compositeKey.KeyValuePairs.length > 0) return compositeKey;
      } catch {
        // Fall through to entity-based lookup
      }
    }

    // Plain value — map it onto the entity's real primary key column (whatever it is called).
    // FromURLSegment also re-parses a delimited segment, covering the case where the try above failed.
    const entityInfo = md.Entities.find(e => e.Name === entityName);
    if (!entityInfo || entityInfo.PrimaryKeys.length === 0) return null;

    return CompositeKey.FromURLSegment(entityInfo, recordId);
  }

  /**
   * Determines the resource type based on entity name
   */
  private determineResourceType(entityName: string): 'record' | 'view' | 'dashboard' | 'artifact' | 'report' {
    return ResourceTypeForEntity(entityName);
  }

  /**
   * Clears the cached recent items (useful for logout)
   */
  public ClearCache(): void {
    this._recentItems$.next([]);
    this._isLoaded = false;
  }

  /** @deprecated Use {@link ClearCache}. */
  public clearCache(): void {
    return this.ClearCache();
  }
}
