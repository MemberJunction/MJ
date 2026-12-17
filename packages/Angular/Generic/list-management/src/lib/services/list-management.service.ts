import { Injectable } from '@angular/core';
import { IMetadataProvider, Metadata, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { MJListEntity, MJListCategoryEntity } from '@memberjunction/core-entities';
import type { ApplyResult } from '@memberjunction/lists-base';
import { EscapeSQLString, IsValidUUID, MJLruCache, NormalizeUUID, UserScopedCacheKey, UUIDMap, UUIDSet } from '@memberjunction/global';
import { BehaviorSubject, Observable } from 'rxjs';
import {
  ListItemViewModel,
  BatchOperationResult,
  RecordMembershipInfo,
  CreateListConfig
} from '../models/list-management.models';
import { CreateListsClient } from '../utils/list-member-changes';

interface CacheEntry<T> {
  data: T;
  timestamp: Date;
}

interface MembershipRow {
  ListID: string;
  RecordID: string;
}

// Keep each IN clause in line with the 500-key batches used by list operations.
const MEMBERSHIP_KEYS_PER_QUERY = 500;
// Eight 500-UUID filters are about 160 KiB. Bound the wire request as well as each SQL clause.
const MEMBERSHIP_QUERIES_PER_BATCH = 8;

function membershipKey(recordID: string): string {
  return IsValidUUID(recordID) ? NormalizeUUID(recordID) : recordID;
}

function* membershipQueries(lists: MJListEntity[], recordIds: string[], counts?: ReadonlyMap<string, number>): Generator<RunViewParams> {
  for (let i = 0; i < lists.length; i += MEMBERSHIP_KEYS_PER_QUERY) {
    const slice = lists.slice(i, i + MEMBERSHIP_KEYS_PER_QUERY);
    const listFilter = `ListID IN ('${slice.map(l => EscapeSQLString(l.ID)).join("','")}')`;
    // Only choose the list-side scan for large selections. Small selections already fit one filter.
    const scanLists = counts && recordIds.length > MEMBERSHIP_KEYS_PER_QUERY &&
      slice.reduce((total, list) => total + (counts.get(list.ID) ?? Infinity), 0) < recordIds.length;
    const query: RunViewParams = {
      EntityName: 'MJ: List Details', Fields: ['ListID', 'RecordID'], ResultType: 'simple',
      IgnoreMaxRows: true, SkipTotalRowCount: true, BypassCache: true, ExtraFilter: listFilter
    };
    if (scanLists) {
      yield query;
      continue;
    }
    for (let j = 0; j < recordIds.length; j += MEMBERSHIP_KEYS_PER_QUERY) {
      const keys = recordIds.slice(j, j + MEMBERSHIP_KEYS_PER_QUERY).map(EscapeSQLString);
      yield { ...query, ExtraFilter: `${listFilter} AND RecordID IN ('${keys.join("','")}')` };
    }
  }
}

/** List IDs are UUIDs. Record IDs may be composite or case-sensitive keys. */
function groupMembership(rows: readonly MembershipRow[]): Map<string, string[]> {
  // Use the first spelling for the public map. Fast-path repeated spellings to
  // avoid normalizing the same list UUID for each of its thousands of members.
  const groups = new Map<string, Set<string>>();
  const byList = new UUIDMap<Set<string>>();
  for (const { ListID, RecordID } of rows) {
    let records = groups.get(ListID) ?? byList.Get(ListID);
    if (!records) {
      records = new Set<string>();
      byList.Set(ListID, records);
      groups.set(ListID, records);
    }
    records.add(RecordID);
  }

  // Preserve the first spelling and insertion order. Only the arrays enter the cache.
  const membership = new Map<string, string[]>();
  for (const [listID, records] of groups) {
    membership.set(listID, Array.from(records));
  }
  return membership;
}

/**
 * Service for managing list operations including data loading, caching,
 * and batch add/remove operations.
 *
 * Multi-provider note: callers under a non-default provider should set
 * `service.Provider = component.ProviderToUse` before invoking any methods.
 */
@Injectable({
  providedIn: 'root'
})
export class ListManagementService {
  private readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  // Cache storage
  private listCache = new Map<string, CacheEntry<MJListEntity[]>>();
  private categoryCache: (CacheEntry<MJListCategoryEntity[]> & { userKey: string }) | null = null;
  /** Bounded: keyed by entity + record-ID set, so unbounded browsing would otherwise grow it all session. */
  private membershipCache = new MJLruCache<string, CacheEntry<Map<string, string[]>>>({ maxSize: 50, ttlMs: this.CACHE_TTL_MS });

  // Loading state subjects
  private loadingSubject = new BehaviorSubject<boolean>(false);
  public Loading$: Observable<boolean> = this.loadingSubject.asObservable();

  /** @deprecated Use {@link Loading$}. */
  public get loading$(): Observable<boolean> {
    return this.Loading$;
  }
  /** @deprecated Use {@link Loading$}. */
  public set loading$(value: Observable<boolean>) {
    this.Loading$ = value;
  }

  private _provider: IMetadataProvider | null = null;

  public get Provider(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }
  public set Provider(value: IMetadataProvider | null) {
    if (this._provider !== value) this.InvalidateCache();
    this._provider = value;
  }

  private checkScope(provider: IMetadataProvider, userID: string | undefined): void {
    if (provider !== this.Provider || UserScopedCacheKey(userID) !== UserScopedCacheKey(provider.CurrentUser?.ID)) {
      throw new Error('The list provider or user changed while reading membership.');
    }
  }

  /**
   * Get lists for a specific entity, with optional caching
   */
  async GetListsForEntity(
    entityId: string,
    userId?: string,
    forceRefresh: boolean = false
  ): Promise<MJListEntity[]> {
    const provider = this.Provider;
    const currentID = provider.CurrentUser?.ID;
    const cacheKey = UserScopedCacheKey(currentID, entityId, userId || 'all');

    // Check cache first
    if (!forceRefresh && cacheKey) {
      const cached = this.listCache.get(cacheKey);
      if (cached && this.isCacheValid(cached)) {
        return cached.data;
      }
    }

    this.loadingSubject.next(true);

    try {
      const rv = RunView.FromMetadataProvider(this.Provider);
      let filter = `EntityID = '${EscapeSQLString(entityId)}'`;

      if (userId) {
        filter += ` AND UserID = '${EscapeSQLString(userId)}'`;
      }

      const result = await rv.RunView<MJListEntity>({
        EntityName: 'MJ: Lists',
        ExtraFilter: filter,
        OrderBy: 'Name', IgnoreMaxRows: true, SkipTotalRowCount: true,
        ResultType: 'entity_object'
      });

      this.checkScope(provider, currentID);
      if (result.Success && result.Results && !result.TotalRowCountIsLowerBound) {
        const lists = result.Results;
        if (cacheKey) this.listCache.set(cacheKey, {
          data: lists,
          timestamp: new Date()
        });
        return lists;
      } else {
        throw new Error(result.ErrorMessage || 'Unable to load the lists for this entity.');
      }
    } finally {
      this.loadingSubject.next(false);
    }
  }

  /** @deprecated Use {@link GetListsForEntity}. */
  async getListsForEntity(
    entityId: string,
    userId?: string,
    forceRefresh: boolean = false
  ): Promise<MJListEntity[]> {
    return this.GetListsForEntity(entityId, userId, forceRefresh);
  }

  /**
   * Get all list categories
   */
  async GetListCategories(forceRefresh: boolean = false): Promise<MJListCategoryEntity[]> {
    const provider = this.Provider;
    const userID = provider.CurrentUser?.ID;
    const userKey = UserScopedCacheKey(userID);
    if (!forceRefresh && this.categoryCache && this.categoryCache.userKey === userKey && this.isCacheValid(this.categoryCache)) {
      return this.categoryCache.data;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<MJListCategoryEntity>({
      EntityName: 'MJ: List Categories',
      OrderBy: 'Name',
      ResultType: 'entity_object'
    });

    this.checkScope(provider, userID);
    if (!result.Success) return [];
    const data = result.Results ?? [];
    if (userKey) this.categoryCache = { userKey, data, timestamp: new Date() };
    return data;
  }

  /** @deprecated Use {@link GetListCategories}. */
  async getListCategories(forceRefresh: boolean = false): Promise<MJListCategoryEntity[]> {
    return this.GetListCategories(forceRefresh);
  }

  /**
   * Get membership information for a set of records
   * Returns a Map where key is listId and value is array of recordIds that are members
   */
  async GetRecordMembership(
    entityId: string,
    recordIds: string[]
  ): Promise<Map<string, string[]>> {
    if (recordIds.length === 0) return new Map();
    const provider = this.Provider;
    const userID = provider.CurrentUser?.ID;
    if (!userID) throw new Error('List membership requires a current user.');
    const lists = await this.GetListsForEntity(entityId, userID);
    this.checkScope(provider, userID);
    if (!lists.length) return new Map();

    // Bulk selections are one-off. Do not sort, stringify and retain a multi-MiB key for each one.
    const cacheKey = recordIds.length <= MEMBERSHIP_KEYS_PER_QUERY
      ? UserScopedCacheKey(userID, JSON.stringify([entityId, lists.map(list => list.ID), [...recordIds].sort()]))
      : null;
    const cached = cacheKey && this.membershipCache.Get(cacheKey);
    if (cached && this.isCacheValid(cached)) return cached.data;

    this.loadingSubject.next(true);
    try {
      const membership = await this.readMembership(lists, recordIds);
      this.checkScope(provider, userID);
      if (cacheKey) this.membershipCache.Set(cacheKey, { data: membership, timestamp: new Date() });
      return membership;
    } finally {
      this.loadingSubject.next(false);
    }
  }

  /** Read the smaller side when the dialog already knows each list's size. */
  private async readMembership(
    lists: MJListEntity[], recordIds: string[], counts?: ReadonlyMap<string, number>
  ): Promise<Map<string, string[]>> {
    const active = lists.filter(list => counts?.get(list.ID) !== 0);
    if (!active.length || !recordIds.length) return new Map();
    const provider = this.Provider;
    const userID = provider.CurrentUser?.ID;
    const rv = RunView.FromMetadataProvider(provider);
    const selected = new Set<string>();
    for (const recordID of recordIds) selected.add(membershipKey(recordID));
    const allowed = new UUIDSet(active.map(list => list.ID));
    const rows: MembershipRow[] = [];
    const requests: RunViewParams[] = [];
    for (const query of membershipQueries(active, recordIds, counts)) {
      requests.push(query);
      if (requests.length === MEMBERSHIP_QUERIES_PER_BATCH) {
        await this.readMembershipBatch(rv, requests.splice(0), allowed, selected, rows);
        this.checkScope(provider, userID);
      }
    }
    if (requests.length) {
      await this.readMembershipBatch(rv, requests, allowed, selected, rows);
      this.checkScope(provider, userID);
    }
    return groupMembership(rows);
  }

  private async readMembershipBatch(
    rv: RunView, queries: RunViewParams[], allowed: UUIDSet, selected: Set<string>, rows: MembershipRow[]
  ): Promise<void> {
    const results = await rv.RunViews<MembershipRow>(queries);
    if (results.length !== queries.length) throw new Error('Incomplete list membership batch.');
    for (const result of results) {
      if (!result.Success || result.TotalRowCountIsLowerBound || !result.Results) {
        throw new Error(result.ErrorMessage || 'Incomplete list membership results.');
      }
      for (const row of result.Results) {
        if (allowed.Has(row.ListID) && selected.has(membershipKey(row.RecordID))) rows.push(row);
      }
    }
  }

  /** @deprecated Use {@link GetRecordMembership}. */
  async getRecordMembership(
    entityId: string,
    recordIds: string[]
  ): Promise<Map<string, string[]>> {
    return this.GetRecordMembership(entityId, recordIds);
  }

  /**
   * Get lists that contain a specific record
   */
  async GetListsForRecord(
    entityId: string,
    recordId: string
  ): Promise<MJListEntity[]> {
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Get list details for this record — read-only lookup
    const detailsResult = await rv.RunView<{ ListID: string }>({
      EntityName: 'MJ: List Details',
      ExtraFilter: `RecordID = '${recordId}'`,
      Fields: ['ListID'],
      ResultType: 'simple'
    });

    if (!detailsResult.Success || !detailsResult.Results || detailsResult.Results.length === 0) {
      return [];
    }

    const listIds = [...new Set(detailsResult.Results.map(d => d.ListID))];

    // Get the lists filtered by entity
    const listIdFilter = listIds.map(id => `'${id}'`).join(',');
    const listsResult = await rv.RunView<MJListEntity>({
      EntityName: 'MJ: Lists',
      ExtraFilter: `ID IN (${listIdFilter}) AND EntityID = '${entityId}'`,
      ResultType: 'entity_object'
    });

    return listsResult.Success ? (listsResult.Results || []) : [];
  }

  /** @deprecated Use {@link GetListsForRecord}. */
  async getListsForRecord(
    entityId: string,
    recordId: string
  ): Promise<MJListEntity[]> {
    return this.GetListsForRecord(entityId, recordId);
  }

  /**
   * Get item count for a list
   */
  async GetListItemCount(listId: string): Promise<number> {
    const rv = RunView.FromMetadataProvider(this.Provider);
    const result = await rv.RunView({
      EntityName: 'MJ: List Details',
      ExtraFilter: `ListID = '${listId}'`,
      ResultType: 'count_only'
    });

    return result.Success ? result.TotalRowCount ?? 0 : 0;
  }

  /** @deprecated Use {@link GetListItemCount}. */
  async getListItemCount(listId: string): Promise<number> {
    return this.GetListItemCount(listId);
  }

  /**
   * Build view models for lists with membership information
   */
  async BuildListViewModels(
    lists: MJListEntity[],
    recordIds: string[],
    membership?: Map<string, string[]>
  ): Promise<ListItemViewModel[]> {
    const provider = this.Provider;
    const userID = provider.CurrentUser?.ID;
    const viewModels: ListItemViewModel[] = [];
    const rv = RunView.FromMetadataProvider(this.Provider);

    // Reuse these counts for the membership plan. A failed count is not an empty list.
    const countMap = new Map<string, number>();
    if (lists.length) {
      const countResults = await rv.RunViews(lists.map(list => ({
        EntityName: 'MJ: List Details',
        ExtraFilter: `ListID = '${EscapeSQLString(list.ID)}'`,
        ResultType: 'count_only' as const,
        BypassCache: true
      })));
      this.checkScope(provider, userID);
      for (const [i, list] of lists.entries()) {
        const count = countResults[i];
        if (!count?.Success || count.TotalRowCount == null || count.TotalRowCountIsLowerBound) {
          throw new Error(count?.ErrorMessage || 'Incomplete list counts.');
        }
        countMap.set(list.ID, count.TotalRowCount);
      }
    }

    const membersByList = new UUIDMap(membership ?? await this.readMembership(lists, recordIds, countMap));
    for (const list of lists) {
      const membershipCount = membersByList.Get(list.ID)?.length ?? 0;
      const totalSelected = recordIds.length;

      viewModels.push({
        list,
        itemCount: countMap.get(list.ID) || 0,
        membershipCount,
        totalSelectedRecords: totalSelected,
        isFullMember: membershipCount === totalSelected && totalSelected > 0,
        isPartialMember: membershipCount > 0 && membershipCount < totalSelected,
        isNotMember: membershipCount === 0,
        lastUpdated: list.__mj_UpdatedAt || new Date(),
        category: undefined, // Can be populated separately if needed
        isSelectedForAdd: false,
        isSelectedForRemove: false
      });
    }

    return viewModels;
  }

  /** @deprecated Use {@link BuildListViewModels}. */
  async buildListViewModels(
    lists: MJListEntity[],
    recordIds: string[],
    membership: Map<string, string[]>
  ): Promise<ListItemViewModel[]> {
    return this.BuildListViewModels(lists, recordIds, membership);
  }

  /**
   * Adds records to one or more lists with one server call per list. Records a list already
   * holds are skipped by the server and counted in `skipped`. `skipDuplicates` is kept for
   * callers; the server never adds a record twice.
   */
  async AddRecordsToLists(
    listIds: string[],
    recordIds: string[],
    skipDuplicates: boolean = true
  ): Promise<BatchOperationResult> {
    const result = this.emptyBatchResult();
    if (recordIds.length === 0) return result;
    const client = CreateListsClient(this.Provider);
    for (const listId of listIds) {
      const applied = await this.callListsClient(() => client.AddRecordsToList(listId, recordIds));
      const added = applied.Counts?.Added ?? 0;
      this.mergeApplyResult(result, applied, added, recordIds.length);
      result.skipped += Math.max(0, recordIds.length - added - this.failedCount(applied, recordIds.length));
    }
    this.membershipCache.Clear();
    return result;
  }

  /** @deprecated Use {@link AddRecordsToLists}. */
  async addRecordsToLists(
    listIds: string[],
    recordIds: string[],
    skipDuplicates: boolean = true
  ): Promise<BatchOperationResult> {
    return this.AddRecordsToLists(listIds, recordIds, skipDuplicates);
  }

  /**
   * Removes records from one or more lists with one server call per list. `recordIds` are the
   * members' `RecordID` values; records a list does not hold are ignored.
   */
  async RemoveRecordsFromLists(
    listIds: string[],
    recordIds: string[]
  ): Promise<BatchOperationResult> {
    const result = this.emptyBatchResult();
    if (recordIds.length === 0) return result;
    const client = CreateListsClient(this.Provider);
    for (const listId of listIds) {
      const applied = await this.callListsClient(() => client.RemoveRecordsFromList(listId, recordIds));
      this.mergeApplyResult(result, applied, applied.Counts?.Removed ?? 0, recordIds.length);
    }
    this.membershipCache.Clear();
    return result;
  }

  /** @deprecated Use {@link RemoveRecordsFromLists}. */
  async removeRecordsFromLists(
    listIds: string[],
    recordIds: string[]
  ): Promise<BatchOperationResult> {
    return this.RemoveRecordsFromLists(listIds, recordIds);
  }

  /**
   * Create a new list
   */
  async CreateList(config: CreateListConfig): Promise<MJListEntity | null> {
    const md = this.Provider;

    try {
      const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', md.CurrentUser);
      list.NewRecord();
      list.Name = config.name;
      list.Description = config.description || '';
      list.EntityID = config.entityId;
      list.UserID = md.CurrentUser.ID;

      if (config.categoryId) {
        list.CategoryID = config.categoryId;
      }

      const saveResult = await list.Save();
      if (saveResult) {
        // Invalidate list cache
        this.invalidateListCache(config.entityId);
        return list;
      }

      return null;
    } catch (error) {
      console.error('Error creating list:', error);
      return null;
    }
  }

  /** @deprecated Use {@link CreateList}. */
  async createList(config: CreateListConfig): Promise<MJListEntity | null> {
    return this.CreateList(config);
  }

  private emptyBatchResult(): BatchOperationResult {
    return { success: 0, failed: 0, skipped: 0, errors: [] };
  }

  /** Runs a client call and turns a thrown error into a failed result. */
  private async callListsClient(call: () => Promise<ApplyResult>): Promise<ApplyResult> {
    try {
      return await call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: message };
    }
  }

  /** Records that failed; all of them when the server gave no counts. */
  private failedCount(applied: ApplyResult, requested: number): number {
    if (applied.Counts) return applied.Counts.Failed;
    return applied.Success ? 0 : requested;
  }

  private mergeApplyResult(result: BatchOperationResult, applied: ApplyResult, succeeded: number, requested: number): void {
    result.success += succeeded;
    result.failed += this.failedCount(applied, requested);
    if (applied.Errors?.length) {
      result.errors.push(...applied.Errors);
    } else if (!applied.Success) {
      result.errors.push(applied.Message || 'The server could not change the list');
    }
  }

  /**
   * Check if a cache entry is still valid
   */
  private isCacheValid<T>(entry: CacheEntry<T>): boolean {
    const now = new Date().getTime();
    const entryTime = entry.timestamp.getTime();
    return (now - entryTime) < this.CACHE_TTL_MS;
  }

  /**
   * Invalidate cache for a specific entity or all caches
   */
  InvalidateCache(entityId?: string): void {
    if (entityId) {
      this.invalidateListCache(entityId);
      this.membershipCache.Clear();
    } else {
      this.listCache.clear();
      this.categoryCache = null;
      this.membershipCache.Clear();
    }
  }

  /** @deprecated Use {@link InvalidateCache}. */
  invalidateCache(entityId?: string): void {
    return this.InvalidateCache(entityId);
  }

  /**
   * Invalidate list cache for a specific entity
   */
  private invalidateListCache(entityId: string): void {
    // Remove all cache entries that start with this entityId
    for (const key of this.listCache.keys()) {
      if (key.startsWith(entityId)) {
        this.listCache.delete(key);
      }
    }
  }
}
