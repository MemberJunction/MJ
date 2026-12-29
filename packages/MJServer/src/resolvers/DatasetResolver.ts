import { Arg, Ctx, Field, InputType, Int, ObjectType, Query, Resolver, AuthorizationError } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { DatabaseProviderBase, DatasetItemFilterType, DatasetItemResultType, LogError, Metadata, UserInfo, type DatasetStatusResultType as ProviderDatasetStatus } from '@memberjunction/core';
import { GetReadOnlyProvider } from '../util.js';
import { PrepareDatasetItemJson } from '../generic/columnarWireFormat.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetImpersonationSession, IsEntityForbiddenDuringImpersonation } from '../auth/impersonationGuard.js';
import { METADATA_DATASET_NAME, MetadataBackendIdentity, MetadataDatasetMemo, MetadataRequestShape, type MemoShape, type MetadataWireFormat } from './metadataDatasetMemo.js';

@ObjectType()
export class DatasetResultType {
  @Field(() => String)
  DatasetID: string;

  @Field(() => String)
  DatasetName: string;

  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String)
  Status: string;

  @Field(() => Date)
  LatestUpdateDate: Date;

  @Field(() => String)
  Results: string;
}

@InputType()
export class DatasetItemFilterTypeGQL {
  @Field(() => String)
  ItemCode: string;

  @Field(() => String)
  Filter: string;
}

export const DatasetItemJsonCache = new WeakMap<
  object,
  { code: string; entityName: string; entityId: string; dateIso: string; rowCount: number; itemJson: string }
>();

/**
 * Request handling shared by the dataset queries. Every read runs as the session's user, so the
 * provider applies that user's entity read permission and row-level security per item, and every
 * client ItemFilter passes the same AST screen as a RunView ExtraFilter before a provider sees it.
 */
export abstract class DatasetResolverBase extends ResolverBase {
  /** The session's user. A dataset read never runs without one: the provider applies no read checks then. */
  protected RequireDatasetUser(userPayload: UserPayload): UserInfo {
    const user = this.GetUserFromPayload(userPayload);
    if (!user) {
      throw new Error('Dataset request refused: the session resolves to no user');
    }
    return user;
  }

  /**
   * Screens every client ItemFilter: one statement, read-only, and subqueries only over entity base
   * views the user can read. Throws on the first refusal. Returns the filters without null entries.
   */
  protected ScreenItemFilters(
    itemFilters: DatasetItemFilterTypeGQL[] | undefined,
    provider: DatabaseProviderBase,
    user: UserInfo,
  ): DatasetItemFilterType[] | undefined {
    if (!itemFilters) return undefined;
    // MJ_Metadata excludes several items with the exact same predicate. This
    // screen depends on the clause, provider and principal, all fixed for the call.
    // Keep every item for the subsequent per-entity checks and SQL scopes.
    const checked = new Set<string>();
    itemFilters.forEach((itemFilter, index) => {
      if (itemFilter && !checked.has(itemFilter.Filter)) {
        this.assertClientClauseUsesEntityBaseViews(itemFilter.Filter, `ItemFilters[${index}].Filter`, provider, user);
        checked.add(itemFilter.Filter);
      }
    });
    return itemFilters.filter((itemFilter) => itemFilter != null);
  }

  /**
   * Applies the API encryption policy to each item's rows, as every other GraphQL read path does:
   * an encrypted field the entity does not allow decrypted over the API leaves as ciphertext or the
   * sentinel. Works on copies, because the rows can be the server cache's own frozen objects.
   */
  protected async ProtectEncryptedFields(
    items: DatasetItemResultType[],
    provider: DatabaseProviderBase,
    user: UserInfo,
    datasetName?: string,
  ): Promise<DatasetItemResultType[]> {
    const isImpersonating = GetImpersonationSession(user) !== null;
    const isSystemMetadataDataset = (datasetName ?? '').trim().toLowerCase() === 'mj_metadata';
    return Promise.all(
      items.map(async (item) => {
        if (isImpersonating && IsEntityForbiddenDuringImpersonation(item.EntityName, user)) {
          if (!isSystemMetadataDataset) {
            throw new AuthorizationError(
              `Dataset item '${item.EntityName}' is prohibited during user impersonation sessions.`
            );
          }
          return { ...item, Results: [] };
        }
        const entity = provider.EntityByName(item.EntityName);
        if (!item.Results?.length || !entity?.EncryptedFields.some((field) => !field.AllowDecryptInAPI)) {
          return item;
        }
        const rows = item.Results.map((row: Record<string, unknown>) => ({ ...row }));
        return { ...item, Results: await this.ArrayFilterEncryptedFieldsForAPI(item.EntityName, rows, user, provider, 'Name') };
      }),
    );
  }

  /**
   * Serializes dataset items to JSON, caching the JSON representation of items whose Results
   * array is frozen and only contains standard fields.
   */
  protected SerializeDatasetItems(items: DatasetItemResultType[], columnar = false): string {
    const standardKeys = new Set(['Code', 'EntityName', 'EntityID', 'LatestUpdateDate', 'Results']);
    const serializedItems: string[] = [];

    for (const item of items) {
      // The database provider emits Success on every item. Reuse only the
      // protected data array and rebind the envelope, including its current date.
      if (Object.prototype.hasOwnProperty.call(item, 'Success')) {
        serializedItems.push(PrepareDatasetItemJson(item, columnar) ?? JSON.stringify(item));
        continue;
      }
      const isArrayAndFrozen = Array.isArray(item.Results) && Object.isFrozen(item.Results);
      const hasOnlyStandardKeys = isArrayAndFrozen && Object.keys(item).every((k) => standardKeys.has(k));

      if (hasOnlyStandardKeys) {
        const dateIso = item.LatestUpdateDate instanceof Date
          ? item.LatestUpdateDate.toISOString()
          : String(item.LatestUpdateDate ?? '');
        const cached = DatasetItemJsonCache.get(item.Results);

        if (
          cached &&
          cached.code === item.Code &&
          cached.entityName === item.EntityName &&
          cached.entityId === item.EntityID &&
          cached.dateIso === dateIso &&
          cached.rowCount === item.Results.length
        ) {
          serializedItems.push(cached.itemJson);
          continue;
        }

        const itemJson = JSON.stringify(item);
        DatasetItemJsonCache.set(item.Results, {
          code: item.Code,
          entityName: item.EntityName,
          entityId: item.EntityID,
          dateIso,
          rowCount: item.Results.length,
          itemJson,
        });
        serializedItems.push(itemJson);
      } else {
        serializedItems.push(JSON.stringify(item));
      }
    }

    return `[${serializedItems.join(',')}]`;
  }
}

@Resolver(DatasetResultType)
export class DatasetResolverExtended extends DatasetResolverBase {
  @Query(() => DatasetResultType)
  async GetDatasetByName(
    @Arg('DatasetName', () => String) DatasetName: string,
    @Ctx() { providers, userPayload }: AppContext,
    @Arg('ItemFilters', () => [DatasetItemFilterTypeGQL], { nullable: 'itemsAndList' }) ItemFilters?: DatasetItemFilterTypeGQL[],
    @Arg('WireFormat', () => String, { nullable: true }) WireFormat?: string,
    /**
     * A client's retry after the rows it got were older than a live status it read (on any server):
     * the memoized `MJ_Metadata` copy and the provider's caches are skipped for this read. It applies
     * only to the memoized `MJ_Metadata` shapes; any other read already re-verifies within the
     * provider's `ServerCacheVerificationTTL`, so it is not offered as a way to force uncached reads.
     */
    @Arg('BypassCache', () => Boolean, { nullable: true }) BypassCache?: boolean
  ) {
    // Check API key scope authorization for dataset read
    await this.CheckAPIKeyScopeAuthorization('dataset:read', DatasetName, userPayload);
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    const user = this.RequireDatasetUser(userPayload);
    const itemFilters = this.ScreenItemFilters(ItemFilters, md, user);

    try {
      // One serialized copy per request shape and wire format serves every caller of system metadata.
      // An impersonating session's items are blanked per caller, so it neither reads nor fills it.
      const shape = DatasetName === METADATA_DATASET_NAME ? MetadataRequestShape(itemFilters) : null;
      if (shape !== null && GetImpersonationSession(user) === null) {
        const format: MetadataWireFormat = WireFormat === 'columnar' ? 'columnar' : 'json';
        return await MetadataDatasetMemo.Instance.Serve(
          md,
          user,
          format,
          shape,
          (items) => this.ProtectEncryptedFields(items, md, user, DatasetName),
          (items) => this.SerializeDatasetItems(items, format === 'columnar'),
          shape === 'canonical' ? itemFilters : undefined,
          BypassCache === true,
        );
      }
      const result = await md.GetDatasetByName(DatasetName, itemFilters, user);
      if (result) {
        return {
          DatasetID: result.DatasetID,
          DatasetName: result.DatasetName,
          Success: result.Success,
          Status: result.Status,
          LatestUpdateDate: result.LatestUpdateDate,
          Results: this.SerializeDatasetItems(await this.ProtectEncryptedFields(result.Results, md, user, DatasetName), WireFormat === 'columnar'),
        };
      } else {
        throw new Error('Error retrieving Dataset: ' + DatasetName);
      }
    } catch (err) {
      LogError(err);
      throw new Error('Error retrieving Dataset: ' + DatasetName + '\n\n' + err);
    }
  }

  /**
   * Fetches only the requested `ItemCodes` of a dataset so warm-stale clients (such as
   * `MJ_Metadata` after 1 entity changes) can download a targeted item delta instead of
   * transferring the entire multi-megabyte dataset.
   */
  @Query(() => DatasetResultType)
  async GetDatasetItemsByCode(
    @Arg('DatasetName', () => String) DatasetName: string,
    @Arg('ItemCodes', () => [String]) ItemCodes: string[],
    @Ctx() { providers, userPayload }: AppContext,
    @Arg('ItemFilters', () => [DatasetItemFilterTypeGQL], { nullable: 'itemsAndList' }) ItemFilters?: DatasetItemFilterTypeGQL[],
    @Arg('WireFormat', () => String, { nullable: true }) WireFormat?: string
  ) {
    await this.CheckAPIKeyScopeAuthorization('dataset:read', DatasetName, userPayload);
    const md = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const user = this.RequireDatasetUser(userPayload);
    const itemFilters = this.ScreenItemFilters(ItemFilters, md, user);

    try {
      const result = await md.GetDatasetItemsByCode(DatasetName, ItemCodes, itemFilters, user);
      if (result) {
        return {
          DatasetID: result.DatasetID,
          DatasetName: result.DatasetName,
          Success: result.Success,
          Status: result.Status,
          LatestUpdateDate: result.LatestUpdateDate,
          Results: this.SerializeDatasetItems(await this.ProtectEncryptedFields(result.Results, md, user, DatasetName), WireFormat === 'columnar'),
        };
      } else {
        throw new Error('Error retrieving Dataset items: ' + DatasetName);
      }
    } catch (err) {
      LogError(err);
      throw new Error('Error retrieving Dataset items: ' + DatasetName + '\n\n' + err);
    }
  }
}

@ObjectType()
export class DatasetStatusResultType {
  @Field(() => String)
  DatasetID: string;

  @Field(() => String)
  DatasetName: string;

  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String)
  Status: string;

  @Field(() => Date)
  LatestUpdateDate: Date;

  @Field(() => String)
  EntityUpdateDates: string;
}

@Resolver(DatasetStatusResultType)
export class DatasetStatusResolver extends DatasetResolverBase {
  @Query(() => DatasetStatusResultType)
  async GetDatasetStatusByName(
    @Arg('DatasetName', () => String) DatasetName: string,
    @Ctx() { providers, userPayload }: AppContext,
    @Arg('ItemFilters', () => [DatasetItemFilterTypeGQL], { nullable: 'itemsAndList' }) ItemFilters?: DatasetItemFilterTypeGQL[]
  ) {
    // Check API key scope authorization for dataset read
    await this.CheckAPIKeyScopeAuthorization('dataset:read', DatasetName, userPayload);
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    const user = this.RequireDatasetUser(userPayload);
    const itemFilters = this.ScreenItemFilters(ItemFilters, md, user);

    try {
      const result = await md.GetDatasetStatusByName(DatasetName, itemFilters, user);
      if (result) {
        const shape = DatasetName === METADATA_DATASET_NAME ? MetadataRequestShape(itemFilters) : null;
        if (shape !== null) {
          this.noteMetadataStatus(md, DatasetName, shape, result);
        }
        return {
          DatasetID: result.DatasetID,
          DatasetName: result.DatasetName,
          Success: result.Success,
          Status: result.Status,
          LatestUpdateDate: result.LatestUpdateDate,
          EntityUpdateDates: JSON.stringify(result.EntityUpdateDates),
        };
      } else {
        throw new Error('Error retrieving Dataset Status: ' + DatasetName);
      }
    } catch (err) {
      LogError(err);
      throw new Error('Error retrieving Dataset Status: ' + DatasetName + '\n\n' + err);
    }
  }

  /**
   * Batch version: fetch status for multiple datasets in a single round-trip.
   * Reduces N separate GetDatasetStatusByName calls to 1 network request.
   */
  @Query(() => [DatasetStatusResultType])
  async GetMultipleDatasetStatusByName(
    @Arg('DatasetNames', () => [String]) DatasetNames: string[],
    @Ctx() { providers, userPayload }: AppContext,
  ): Promise<DatasetStatusResultType[]> {
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    const user = this.RequireDatasetUser(userPayload);
    const results: DatasetStatusResultType[] = [];

    // Execute all status checks in parallel
    const statusPromises = DatasetNames.map(async (name) => {
      await this.CheckAPIKeyScopeAuthorization('dataset:read', name, userPayload);
      return md.GetDatasetStatusByName(name, undefined, user);
    });

    const statuses = await Promise.all(statusPromises);

    for (const [index, result] of statuses.entries()) {
      if (result) {
        this.noteMetadataStatus(md, DatasetNames[index], 'unfiltered', result);
        results.push({
          DatasetID: result.DatasetID,
          DatasetName: result.DatasetName,
          Success: result.Success,
          Status: result.Status,
          LatestUpdateDate: result.LatestUpdateDate,
          EntityUpdateDates: JSON.stringify(result.EntityUpdateDates),
        } as DatasetStatusResultType);
      }
    }

    return results;
  }

  /**
   * A successful `MJ_Metadata` status read for a memoized shape tells the memo what the dataset looks like now,
   * so a newer status supersedes its copy and any build already reading an older one.
   */
  private noteMetadataStatus(md: DatabaseProviderBase, datasetName: string, shape: MemoShape, result: ProviderDatasetStatus): void {
    if (datasetName === METADATA_DATASET_NAME && result.Success === true) {
      MetadataDatasetMemo.Instance.NoteLiveStatus(MetadataBackendIdentity(md), shape, JSON.stringify(result.EntityUpdateDates));
    }
  }
}
