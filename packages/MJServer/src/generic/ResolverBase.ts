import { CurrentTenantWritePolicy, IsTenantWriteScoped } from '../multiTenancy/index.js';
import {
  AggregateExpression,
  BaseEntity,
  BaseEntityResult,
  BaseEntityEvent,
  CompositeKey,
  DatabaseProviderBase,
  EntityFieldTSType,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  EntitySaveOptions,
  HidesEncryptedFieldsFromAPI,
  IMetadataProvider,
  IRunViewProvider,
  KeyValuePair,
  LogDebug,
  LogError,
  LogStatus,
  IsClientSafeRefusal,
  MarkClientSafeRefusal,
  Metadata,
  ProjectEntityValuesForUser,
  ReadableFieldsTransportKey,
  RecordChangeFieldSecurityProjector,
  RecordChangePayloadFields,
  RecordPassesReadHooks,
  RowsPassingReadHooks,
  LoadRecordPassingReadHooks,
  ReadHooksApplyTo,
  RunView,
  RunViewParams,
  RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import { MJAuditLogEntity, MJErrorLogEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { ClientClauseScreen, UserCache, type EntityBaseViewAllowList } from '@memberjunction/generic-database-provider';
import { PubSubEngine, AuthorizationError } from 'type-graphql';
import { GraphQLError } from 'graphql';
import { RefusalExtensions } from './refusalExtensions.js';
import { AssertAPIKeyScopeForRequest } from '../auth/APIKeyRequestScope.js';
import sql from 'mssql';
import { httpTransport, CloudEvent, emitterFor } from 'cloudevents';

import { RunViewGenericParams, UserPayload } from '../types.js';
import { RunDynamicViewInput, RunViewByIDInput, RunViewByNameInput } from './RunViewResolver.js';
import { DeleteOptionsInput } from './DeleteOptionsInput.js';
import { MJEvent, MJEventType, MJGlobal, ENCRYPTED_SENTINEL, EscapeSQLString, IsValueEncrypted, IsOnlyTimezoneShift } from '@memberjunction/global';
import { SQLParser, IsBalancedSQLFragment, LexSQL } from '@memberjunction/sql-parser';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { EncryptionEngine } from '@memberjunction/encryption';
import { PUSH_STATUS_UPDATES_TOPIC, publishStatusUpdate } from './PushStatusResolver.js';
import { CACHE_INVALIDATION_TOPIC, MayBroadcastRecordData } from './CacheInvalidationResolver.js';
import { PubSubManager } from './PubSubManager.js';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { ClientSafeViewFailure, ClientSafeViewResult } from './viewQueryFailure.js';
import { Subscription } from 'rxjs';

/**
 * Entities whose update is always hydrated from the stored row, never from the client's `OldValues___`, though they
 * do not track record changes: their server-side write rules compare against the prior state, which a client could
 * otherwise supply itself (lower-case names). See `ResolverBase.MustLoadTruthFromDatabase`.
 *
 * `mj: conversations` and `mj: ai agent sessions` carry the anonymous realtime-session ownership key
 * (`ExternalID` / `ConversationID`), which their server entities refuse an anonymous visitor to change — a rule
 * that decides on `Dirty`, so the baseline must be the stored row, not a client-supplied one.
 *
 * `mj: artifact permissions`, `mj: collection permissions` and `mj: dashboard permissions`: their save and
 * permission checks decide from the stored grantor and target columns, so those must come from the database.
 *
 * `mj: files`: its server entity refuses a change to `ProviderID` or `ProviderKey` on an existing row, a rule that
 * decides on `Dirty`, so the baseline must be the stored row even where a host turns record-change tracking off.
 *
 * `mj: tasks`: its server entity decides from the stored row whether a task is a workflow or a workflow step and
 * which of the task graph's fields a save changes (a rule that decides on `Dirty`), so the baseline must be the
 * stored row.
 *
 * `mj: resource permissions` is refused a change to its grant fields (status, level, grantee, resource, grantor,
 * time window) without grant rights, a rule that decides on `Dirty` and reads the stored grantee and grantor, so
 * the baseline must be the stored row.
 *
 * `mj: user routines` is refused a save by anyone but an Owner-type user unless both the stored and the new
 * `UserID` are the caller, a rule that reads the stored owner, so the baseline must be the stored row.
 *
 * `mj: tasks`, `mj: task dependencies`, `mj: task types` and `mj: ai agent requests` have task-graph rules that
 * decide on `Dirty` and stored values, so the baseline must be the stored row.
 *
 * `mj: conversation details`: its write check decides from the stored row (who wrote a person's message, its role,
 * the owner's rating), so the baseline must be the stored row, not a client-supplied one.
 */
const ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW: ReadonlySet<string> = new Set([
  'mj: data context items',
  'mj: conversations',
  'mj: ai agent sessions',
  'mj: artifact permissions',
  'mj: collection permissions',
  'mj: dashboard permissions',
  'mj: files',
  'mj: tasks',
  'mj: resource permissions',
  'mj: user routines',
  'mj: task dependencies',
  'mj: task types',
  'mj: ai agent requests',
  'mj: conversation details',
  'mj: scheduled jobs',
  'mj: api keys',
]);

/** Scalar or structured entity field value carried in a save-conflict diagnostic entry. */
type ConflictFieldValue = string | number | boolean | Date | object | null | undefined;

/** One field's values in a save-conflict diagnostic. */
interface ConflictDiagnosticEntry<TValue = ConflictFieldValue> {
  FieldName: string;
  ClientOldValue?: TValue;
  ClientNewValue?: TValue;
  DBValue?: TValue;
}

export class ResolverBase {
  private static _emit = process.env.CLOUDEVENTS_HTTP_TRANSPORT ? emitterFor(httpTransport(process.env.CLOUDEVENTS_HTTP_TRANSPORT)) : null;
  private static _cloudeventsHeaders = process.env.CLOUDEVENTS_HTTP_HEADERS ? JSON.parse(process.env.CLOUDEVENTS_HTTP_HEADERS) : {};

  private static _eventSubscriptionKey: string = '___MJServer___ResolverBase___EventSubscriptions';
  private get EventSubscriptions(): Map<string, Subscription> {
    // here we use the global object store instead of a static member becuase in some cases based on import code paths/bundling/etc, the static member
    // could actually be duplicated and we'd end up with multiple instances of the same map, which would be bad.
    const g = MJGlobal.Instance.GetGlobalObjectStore();
    if (!g[ResolverBase._eventSubscriptionKey]) {
      LogDebug(`>>>>> MJServer.ResolverBase.EventSubscriptions: Creating new Map - this should only happen once per server instance <<<<<<`);
      g[ResolverBase._eventSubscriptionKey] = new Map<string, Subscription>();
    }
    return g[ResolverBase._eventSubscriptionKey];
  }

  /**
   * Maps field names to their GraphQL-safe CodeNames and handles encryption for API responses.
   *
   * For encrypted fields coming from raw SQL queries (not entity objects):
   * - AllowDecryptInAPI=true: Decrypt the value before sending to client
   * - AllowDecryptInAPI=false + SendEncryptedValue=true: Keep encrypted ciphertext
   * - AllowDecryptInAPI=false + SendEncryptedValue=false: Replace with sentinel
   *
   * Returns a COPY — `dataObject` is never written to. Callers routinely pass rows straight
   * from `findBy`/`RunView`, which are the server cache's own objects held by reference, and
   * `LocalCacheManager` deep-freezes them. Renaming in place therefore threw
   * `Cannot add property _mj__CreatedAt, object is not extensible` on every `UserByEmail` /
   * `UserByID` / `UserByEmployeeID` call and on every generated single-record resolver whose
   * entity has caching enabled. (Before the freeze it did something worse but quieter: it
   * rewrote the cached row's keys, so later readers were served transport-shaped rows that
   * `BaseEntity.SetMany` rejects.) Copying here fixes every call site at once and makes the
   * hazard unreachable for future ones.
   *
   * @param entityName - The entity name
   * @param dataObject - The data object with field values. Not modified.
   * @param contextUser - Optional user context for decryption (required for encrypted fields)
   * @returns A new object in transport shape, or null when there is nothing to map
   */
  protected async MapFieldNamesToCodeNames(
    entityName: string,
    dataObject: any,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    deniedReadFields?: Set<string>,
    recordChangeProjector?: RecordChangeFieldSecurityProjector,
    readHooksChecked = false
  ): Promise<any> {
    // Return null for empty objects (e.g. when no rows found due to RLS filtering)
    if (!dataObject || Object.keys(dataObject).length === 0) {
      return null;
    }
    if (!readHooksChecked && !(await RecordPassesReadHooks(entityName, dataObject as Record<string, unknown>, contextUser, provider))) {
      return null;
    }
    // Shallow copy up front so every write below lands on our object, never the caller's.
    dataObject = { ...dataObject };

    // for the given entity name provided, check to see if there are any fields
    // where the code name is different from the field name, and for just those
    // fields, iterate through the dataObject and REPLACE the property that has the field name
    // with the CodeName, because we can't transfer those via GraphQL as they are not
    // valid property names in GraphQL
    {
      const md = provider ?? new Metadata();
      const entityInfo = md.EntityByName(entityName);
      if (!entityInfo) throw new Error(`Entity ${entityName} not found in metadata`);
      // const fields = entityInfo.Fields.filter((f) => f.Name !== f.CodeName || f.Name.startsWith('__mj_'));
      // FIELD-LEVEL SECURITY — this is the authoritative read boundary for every GraphQL
      // return path (single-record resolvers, external-data-source loads, and anything else
      // routed through here), sitting exactly where encryption masking already lives.
      //
      // The denied set is normally computed ONCE per (entity, user) by the caller and passed
      // in: this method runs once per ROW, so resolving it here would cost fields x rows
      // aggregations. We fall back to computing it when a caller doesn't supply it (the
      // single-record resolvers, where "once per row" and "once per request" are the same
      // thing) rather than failing open — a missing argument must never mean missing security.
      const denied = deniedReadFields ?? (
        entityInfo.EnableFieldLevelSecurity && contextUser
          ? entityInfo.GetDeniedReadFields(contextUser)
          : null
      );

      const mapper = new FieldMapper();
      entityInfo.Fields.forEach((f) => {
        if (dataObject.hasOwnProperty(f.Name)) {
          // GraphQL doesn't allow us to pass back fields with __ so we are mapping our special field cases that start with __mj_ to _mj__ for transport - they are converted back on the other side automatically
          const mappedFieldName = mapper.MapFieldName(f.CodeName);
          if (denied?.has(f.Name.trim().toLowerCase())) {
            // Omit entirely rather than nulling — a null is indistinguishable from a real
            // null value, and the client should see the field as absent, not as empty.
            // Both key shapes are removed because callers reach this method with rows keyed
            // either way depending on whether mapping has already run.
            delete dataObject[f.Name];
            delete dataObject[mappedFieldName];
            return;
          }
          if (mappedFieldName !== f.Name) {
            dataObject[mappedFieldName] = dataObject[f.Name];
            delete dataObject[f.Name];
          }
        }
      });

      // Field security, second half: say IN-BAND which fields this caller may read. Deleting the
      // key above is not enough on its own — GraphQL emits every SELECTED field regardless, so a
      // denied field the client asked for arrives as an explicit null it cannot tell apart from a
      // genuine one. The client must not settle that from its own metadata: during the window
      // after a permission change its copy disagrees with ours, and once metadata filtering lands
      // (issue #3485) it may not hold the permission rows at all. Null for unrestricted callers,
      // which is nearly every request.
      const readableFields = this.BuildReadableFieldsTransportValue(entityInfo, denied);
      if (readableFields) {
        dataObject[ReadableFieldsTransportKey] = readableFields;
      }

      // Field security, third part — the audit trail. A 'MJ: Record Changes' row carries the old
      // and new values of ANOTHER entity's fields, and its own EnableFieldLevelSecurity flag is
      // off, so everything above is a no-op for it and the payload would flow out untouched. The
      // projector recomputes the denied set against the entity each row is about; see
      // RecordChangeFieldSecurityProjector for what each payload column gets.
      //
      // Same "a missing argument must never mean missing security" rule as the denied set above:
      // the projector is normally built ONCE per request by the array caller and passed in, and
      // we build one here when it wasn't — the single-record resolvers, where once-per-row and
      // once-per-request are the same thing.
      if (contextUser && RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo)) {
        const projector = recordChangeProjector ?? new RecordChangeFieldSecurityProjector(md, contextUser);
        dataObject = projector.ProjectRow(dataObject);
      }

      // Handle encrypted fields - data from raw SQL queries is still encrypted
      const encryptedFields = entityInfo.EncryptedFields;
      if (encryptedFields.length > 0) {
        for (const field of encryptedFields) {
          const fieldName = field.CodeName;
          const value = dataObject[fieldName];

          // Skip null/undefined values
          if (value === null || value === undefined) continue;

          // Check if value is encrypted (raw SQL returns encrypted values)
          const engine = EncryptionEngine.Instance;
          await engine.Config(false, contextUser);
          const keyMarker = field.EncryptionKeyID ? engine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
          if (typeof value === 'string' && IsValueEncrypted(value, keyMarker)) {
            if (field.AllowDecryptInAPI) {
              // Decrypt the value for the client
              if (contextUser) {
                try {
                  const decryptedValue = await engine.Decrypt(value, contextUser);
                  dataObject[fieldName] = decryptedValue;
                } catch (err) {
                  LogError(`Failed to decrypt field ${fieldName} for API response: ${err}`);
                  // On decryption failure, use sentinel for safety
                  dataObject[fieldName] = ENCRYPTED_SENTINEL;
                }
              } else {
                // No context user, can't decrypt - use sentinel
                dataObject[fieldName] = ENCRYPTED_SENTINEL;
              }
            } else if (!field.SendEncryptedValue) {
              // AllowDecryptInAPI=false and SendEncryptedValue=false - use sentinel
              dataObject[fieldName] = ENCRYPTED_SENTINEL;
            }
            // else: AllowDecryptInAPI=false and SendEncryptedValue=true - keep encrypted value as-is
          } else {
            // A value not in the encrypted format gets the same rule as FilterEncryptedFieldsForAPI
            dataObject[fieldName] = await this.apiValueForClearEncryptedField(field, value, fieldName, contextUser);
          }
        }
      }
    }
    return dataObject;
  }

  /**
   * The value an API caller gets for an encrypted field whose value is not in the encrypted
   * format: the value itself when the field allows decryption in the API, its ciphertext when the
   * field sends encrypted values, else the sentinel. Encryption failure gives the sentinel.
   */
  private async apiValueForClearEncryptedField(
    field: EntityFieldInfo,
    value: unknown,
    fieldName: string,
    contextUser?: UserInfo
  ): Promise<unknown> {
    if (field.AllowDecryptInAPI) return value;
    if (!field.SendEncryptedValue || typeof value !== 'string' || !field.EncryptionKeyID) return ENCRYPTED_SENTINEL;
    try {
      return await EncryptionEngine.Instance.Encrypt(value, field.EncryptionKeyID, contextUser);
    } catch (err) {
      LogError(`Failed to re-encrypt field ${fieldName} for API response: ${err}`);
      return ENCRYPTED_SENTINEL;
    }
  }

  /**
   * Reverse-maps GraphQL-safe field names back to entity CodeNames in a mutation input object.
   * For example, `_mj__integration_SyncStatus` is mapped back to `__mj_integration_SyncStatus`.
   * Also reverse-maps keys inside the `OldValues___` array if present.
   * This is the inverse of MapFieldNamesToCodeNames and must be called before passing
   * GraphQL input to entity SetMany() or field lookups.
   */
  protected ReverseMapInputFieldNames(input: Record<string, unknown>): Record<string, unknown> {
    const mapper = new FieldMapper();
    const mapped: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (key === 'OldValues___') {
        // Reverse-map the Key property inside each OldValues entry
        const oldValues = input[key] as Array<{ Key: string; Value: unknown }>;
        mapped[key] = oldValues.map((item) => ({
          Key: mapper.ReverseMapFieldName(item.Key),
          Value: item.Value,
        }));
      } else if (key === 'RestoreContext___') {
        // Pass through the restore-context blob unchanged — its inner field
        // names (SourceChangeID, Reason) are not entity-field names.
        mapped[key] = input[key];
      } else {
        mapped[mapper.ReverseMapFieldName(key)] = input[key];
      }
    }
    return mapped;
  }

  /**
   * Applies an inbound RestoreContext___ blob to a server-side BaseEntity.
   * Mirrors the OldValues___ pattern — the client-side BaseEntity's
   * `_restoreContext` doesn't traverse the network, so the server must
   * reconstruct it from the mutation input before calling Save().
   *
   * Returns true when context was applied; false when no context was on the input.
   */
  protected applyRestoreContext(
    entityObject: BaseEntity,
    input: { RestoreContext___?: { SourceChangeID?: string; Reason?: string | null } | null },
  ): boolean {
    const ctx = input?.RestoreContext___;
    if (!ctx || !ctx.SourceChangeID) return false;
    entityObject.SetRestoreContext(ctx.SourceChangeID, ctx.Reason ?? null);
    return true;
  }

  /**
   * Array form of {@link MapFieldNamesToCodeNames}. Returns a NEW array of NEW objects; neither
   * the input array nor its rows are modified. Both matter: the cache freezes the array as well
   * as the rows it contains, so collecting the mapped copies (rather than mapping in place and
   * returning the original) is what makes this safe on cache-served input.
   */
  protected async ArrayMapFieldNamesToCodeNames(entityName: string, dataObjectArray: any[], contextUser?: UserInfo, provider?: IMetadataProvider): Promise<any[]> {
    if (!dataObjectArray || dataObjectArray.length === 0) {
      return dataObjectArray;
    }
    // Run the read hooks once for the whole array; the per-row mapper below then skips them.
    dataObjectArray = await RowsPassingReadHooks(entityName, dataObjectArray as Record<string, unknown>[], contextUser, provider);
    if (dataObjectArray.length === 0) {
      return [];
    }
    // Resolve the field-security denied set ONCE for the whole array and pass it into the
    // per-row mapper. MapFieldNamesToCodeNames runs once per row, so computing this inside
    // the loop would be fields x rows aggregations — 40,000 for a 1,000-row x 40-column
    // result, each re-scanning the user's roles and allocating. Gated on the entity-level
    // flag so non-FLS entities (nearly all of them) don't even resolve the entity twice.
    const md = provider ?? new Metadata();
    const entityInfo = md.EntityByName(entityName);
    const deniedReadFields = entityInfo?.EnableFieldLevelSecurity && contextUser
      ? entityInfo.GetDeniedReadFields(contextUser)
      : undefined;
    // Record Changes payload security is resolved per DISTINCT target entity, and one array can
    // span many — so the projector, which owns that memo, must outlive the row loop. Built once
    // here for the same reason the denied set above is: GetDeniedReadFields walks every field on
    // an entity and must never be called per row.
    const recordChangeProjector = contextUser && RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo)
      ? new RecordChangeFieldSecurityProjector(md, contextUser)
      : undefined;
    const mapped: any[] = [];
    for (const element of dataObjectArray) {
      mapped.push(await this.MapFieldNamesToCodeNames(entityName, element, contextUser, provider, deniedReadFields, recordChangeProjector, true));
    }
    return mapped;
  }

  /**
   * The CodeNames this user may read on this entity, for the field-security transport key — or
   * null when there is nothing to state (no denials, so every field is readable and the client
   * needs no help distinguishing a withheld null from a genuine one).
   *
   * Carries entity field NAMES, not CodeNames and not the `_mj__` transport shape. The client
   * consumes this after it has already reversed the transport mapping, and it matches names
   * against `EntityFieldInfo.Name` — the same key the denied set itself is built from. Sending
   * the one shape both sides already agree on avoids a second mapping that could drift.
   */
  protected BuildReadableFieldsTransportValue(
    entityInfo: EntityInfo,
    deniedReadFields: Set<string> | null | undefined
  ): string[] | null {
    if (!deniedReadFields || deniedReadFields.size === 0) {
      return null;
    }
    return entityInfo.Fields
      .filter((f) => !deniedReadFields.has(f.Name.trim().toLowerCase()))
      .map((f) => f.Name);
  }

  /**
   * Loads a single external-data-source-backed entity record by primary key and returns it in
   * GraphQL field-name (CodeName) shape, or null if not found.
   *
   * External entities (`Entity.ExternalDataSourceID` set) have no MJ base view or sproc — their
   * data is proxied live from a remote system — so the generated single-record resolver cannot run
   * `SELECT * FROM <baseView>`. Instead it loads through a BaseEntity object, whose `InnerLoad`
   * the data provider dispatches to the external read router's `LoadExternalRecord` (a composite-key
   * aware, quoted, parameter-bound single-record lookup), applying the same RLS gate and field
   * post-processing (decryption / datetime normalization) as the MJ-DB path. The caller is
   * responsible for the `CheckUserReadPermissions` gate beforehand.
   */
  protected async LoadExternalRecordByKey<T>(
    entityName: string,
    compositeKey: CompositeKey,
    provider: DatabaseProviderBase,
    userPayload: UserPayload,
  ): Promise<T | null> {
    const contextUser = this.GetUserFromPayload(userPayload);
    const entityObject = await provider.GetEntityObject(entityName, contextUser);
    const loaded = await entityObject.InnerLoad(compositeKey);
    if (!loaded) {
      return null;
    }
    const mapped = await this.MapFieldNamesToCodeNames(entityName, entityObject.GetAll(), contextUser);
    return mapped as T;
  }

  /**
   * Filters encrypted field values before sending to the API client.
   *
   * For each encrypted field in the entity:
   * - If AllowDecryptInAPI is true: value passes through unchanged (already decrypted by data provider)
   * - If AllowDecryptInAPI is false and SendEncryptedValue is true: re-encrypt and send ciphertext
   * - If AllowDecryptInAPI is false and SendEncryptedValue is false: replace with sentinel value
   *
   * @param entityName - Name of the entity
   * @param dataObject - The data object containing field values
   * @param encryptionEngine - Optional encryption engine for re-encryption (lazy loaded if needed)
   * @param contextUser - User context for encryption operations
   * @param fieldKey - What the object's keys are: field CodeNames (GraphQL transport rows, the
   *   default) or field Names (raw provider rows, such as dataset item results)
   * @returns The filtered data object
   */
  protected async FilterEncryptedFieldsForAPI(
    entityName: string,
    dataObject: Record<string, unknown>,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    fieldKey: 'CodeName' | 'Name' = 'CodeName'
  ): Promise<Record<string, unknown>> {
    if (!dataObject) return dataObject;

    const md = provider ?? new Metadata();
    const entityInfo = md.EntityByName(entityName);
    if (!entityInfo) return dataObject;

    // Find all encrypted fields that need filtering
    const encryptedFields = entityInfo.EncryptedFields;
    if (encryptedFields.length === 0) return dataObject;

    // Process each encrypted field
    for (const field of encryptedFields) {
      const fieldName = fieldKey === 'Name' ? field.Name : field.CodeName;
      const value = dataObject[fieldName];

      // Skip null/undefined values
      if (value === null || value === undefined) continue;

      // If AllowDecryptInAPI is true, the decrypted value passes through
      if (field.AllowDecryptInAPI) continue;

      // AllowDecryptInAPI is false - we need to filter the value
      const engine = EncryptionEngine.Instance;
      await engine.Config(false, contextUser);
      const keyMarker = field.EncryptionKeyID ? engine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
      if (field.SendEncryptedValue) {
        // Re-encrypt the value before sending
        // Only re-encrypt if it's not already encrypted (data provider decrypted it)
        if (typeof value === 'string' && !IsValueEncrypted(value, keyMarker)) {
          try {
            const encryptedValue = await engine.Encrypt(
              value,
              field.EncryptionKeyID as string,
              contextUser
            );
            dataObject[fieldName] = encryptedValue;
          } catch (err) {
            // If re-encryption fails, use sentinel for safety
            LogError(`Failed to re-encrypt field ${fieldName} for API response: ${err}`);
            dataObject[fieldName] = ENCRYPTED_SENTINEL;
          }
        }
        // If already encrypted (shouldn't happen normally), keep as-is
      } else {
        // SendEncryptedValue is false - replace with sentinel
        dataObject[fieldName] = ENCRYPTED_SENTINEL;
      }
    }

    return dataObject;
  }

  /**
   * Filters encrypted fields for an array of data objects. `fieldKey` is as for
   * {@link FilterEncryptedFieldsForAPI}.
   */
  protected async ArrayFilterEncryptedFieldsForAPI(
    entityName: string,
    dataObjectArray: Record<string, unknown>[],
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    fieldKey: 'CodeName' | 'Name' = 'CodeName'
  ): Promise<Record<string, unknown>[]> {
    if (!dataObjectArray || dataObjectArray.length === 0) return dataObjectArray;

    // Check if entity has any encrypted fields first to avoid unnecessary processing
    const md = provider ?? new Metadata();
    const entityInfo = md.EntityByName(entityName);
    if (!entityInfo) return dataObjectArray;

    const encryptedFields = entityInfo.Fields.filter(f => f.Encrypt && !f.AllowDecryptInAPI);
    if (encryptedFields.length === 0) return dataObjectArray;

    // Process each element
    for (const element of dataObjectArray) {
      await this.FilterEncryptedFieldsForAPI(entityName, element, contextUser, provider, fieldKey);
    }

    return dataObjectArray;
  }

  /**
   * Renders one `findBy` predicate value as the SQL literal text it will become inside the
   * `ExtraFilter` that method builds.
   *
   * The two slots have different exposure, so they are handled differently:
   *
   * - **Quoted slot** (`NeedsQuotes` — every type except Number and Boolean). The value sits
   *   inside a single-quoted literal, so it is escaped with `EscapeSQLString`: quotes are
   *   doubled and null bytes stripped, leaving the payload inert *inside* the literal.
   * - **Unquoted slot** (Number and Boolean fields). There is no literal to break out of
   *   here — the value lands in the clause bare, so a string value simply *is* SQL and no
   *   amount of quote escaping helps. Only a genuine number or boolean is accepted; anything
   *   else is refused rather than interpolated. Numeric and boolean strings are accepted too
   *   (a client may legitimately send `"42"`), since neither can carry SQL.
   *
   * A `null`/`undefined` value is refused in either slot. `EscapeSQLString` maps both to `''`
   * by design, which would silently turn a by-value lookup into `Field = ''` — for this
   * caller a missing value is a bug, not a query.
   *
   * @param value the raw value supplied for the field
   * @param fieldName field name, for the error message
   * @param entity entity name, for the error message
   * @param needsQuotes whether the field's type requires a quoted literal
   * @returns the literal text (including quotes when the slot is quoted)
   * @throws when the value cannot be rendered safely for the slot it is destined for
   */
  private formatFilterValue(value: unknown, fieldName: string, entity: string, needsQuotes: boolean): string {
    if (value === null || value === undefined) {
      throw new Error(
        `Field ${fieldName} in entity ${entity} was given a ${value === null ? 'null' : 'undefined'} value. findBy builds an equality predicate, which needs a value to compare against.`
      );
    }

    if (needsQuotes) {
      return `'${EscapeSQLString(String(value))}'`;
    }

    // Unquoted slot — accept only what cannot carry SQL, and render it exactly as before.
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      return String(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
      if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase();
    }

    throw new Error(
      `Field ${fieldName} in entity ${entity} is a numeric or boolean field, so its value is not quoted in the filter — only a number or boolean can be used. Received: ${typeof value}.`
    );
  }

  protected async findBy<T = any>(provider: DatabaseProviderBase, entity: string, params: any, contextUser: UserInfo): Promise<Array<T>> {
    // build the SQL query based on the params passed in
    const rv = provider as any as IRunViewProvider;
    const e = provider.Entities.find((e) => e.Name === entity);
    if (!e) throw new Error(`Entity ${entity} not found in metadata`);
    // now build a SQL string using the entityInfo and using the properties in the params object
    let extraFilter = "";
    const keys = Object.keys(params);
    keys.forEach((k, i) => {
      if (i > 0) extraFilter += ' AND ';
      // look up the field in the entityInfo to see if it needs quotes
      const field = e.Fields.find((f) => f.Name === k);
      if (!field) throw new Error(`Field ${k} not found in entity ${entity}`);
      extraFilter += `${k} = ${this.formatFilterValue(params[k], k, entity, field.NeedsQuotes)}`;
    });

    // ok, now we have a SQL string, run it and return the results
    // use the SQLServerDataProvider
    const result = await rv.RunView({
      EntityName: entity,
      ExtraFilter: extraFilter,
    }, contextUser)
    if (result && result.Success && result.Results.length > 0) {
      return result.Results;
    }
    else {
      return [];
    }
  }

  async RunViewByNameGeneric(viewInput: RunViewByNameInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunViewByNameGeneric received aggregates: viewName=${viewInput.ViewName}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const rv = provider as any as IRunViewProvider;
      const result = await rv.RunView<MJUserViewEntityExtended>({
        EntityName: 'MJ: User Views',
        // SECURITY: the view name is client-supplied and lands inside a SQL literal.
        ExtraFilter: "Name='" + EscapeSQLString(viewInput.ViewName) + "'",
      }, userPayload.userRecord);
      if (result && result.Success && result.Results.length > 0) {
        const viewInfo = result.Results[0];
        return this.RunViewGenericInternal(
          provider,
          viewInfo,
          viewInput.ExtraFilter,
          viewInput.OrderBy,
          viewInput.UserSearchString,
          viewInput.ExcludeUserViewRunID,
          viewInput.OverrideExcludeFilter,
          viewInput.SaveViewResults,
          viewInput.Fields,
          viewInput.IgnoreMaxRows,
          viewInput.ExcludeDataFromAllPriorViewRuns,
          viewInput.ForceAuditLog,
          viewInput.AuditLogDescription,
          viewInput.ResultType,
          userPayload,
          viewInput.MaxRows,
          viewInput.StartRow,
          viewInput.Aggregates,
          viewInput.AfterKey
            ? CompositeKey.FromKeyValuePairs((viewInput.AfterKey as { KeyValuePairs: { FieldName: string; Value: string }[] }).KeyValuePairs)
            : undefined,
          viewInput.BypassCache,
          viewInput.DataSource
        );
      }
      else {
        LogError(`RunViewByNameGeneric: View ${viewInput.ViewName} not found or no results returned`);
        return null;
      }
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async RunViewByIDGeneric(viewInput: RunViewByIDInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunViewByIDGeneric received aggregates: viewID=${viewInput.ViewID}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const contextUser = this.GetUserFromPayload(userPayload);
      const viewInfo = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
      await viewInfo.Load(viewInput.ViewID);
      return this.RunViewGenericInternal(
        provider,
        viewInfo,
        viewInput.ExtraFilter,
        viewInput.OrderBy,
        viewInput.UserSearchString,
        viewInput.ExcludeUserViewRunID,
        viewInput.OverrideExcludeFilter,
        viewInput.SaveViewResults,
        viewInput.Fields,
        viewInput.IgnoreMaxRows,
        viewInput.ExcludeDataFromAllPriorViewRuns,
        viewInput.ForceAuditLog,
        viewInput.AuditLogDescription,
        viewInput.ResultType,
        userPayload,
        viewInput.MaxRows,
        viewInput.StartRow,
        viewInput.Aggregates,
        undefined,
        viewInput.BypassCache,
        viewInput.DataSource
      );
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async RunDynamicViewGeneric(viewInput: RunDynamicViewInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunDynamicViewGeneric received aggregates: entityName=${viewInput.EntityName}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const md = provider;
      const entity = md.Entities.find((e) => e.Name === viewInput.EntityName);
      if (!entity) throw new Error(`Entity ${viewInput.EntityName} not found in metadata`);

      const viewInfo: MJUserViewEntityExtended = {
        ID: '',
        Entity: viewInput.EntityName,
        EntityID: entity.ID,
        EntityBaseView: entity.BaseView as string,
      } as MJUserViewEntityExtended; // only providing a few bits of data here, but it's enough to get the view to run

      return this.RunViewGenericInternal(
        provider,
        viewInfo,
        viewInput.ExtraFilter,
        viewInput.OrderBy,
        viewInput.UserSearchString,
        viewInput.ExcludeUserViewRunID,
        viewInput.OverrideExcludeFilter,
        false,
        viewInput.Fields,
        viewInput.IgnoreMaxRows,
        false,
        viewInput.ForceAuditLog,
        viewInput.AuditLogDescription,
        viewInput.ResultType,
        userPayload,
        viewInput.MaxRows,
        viewInput.StartRow,
        viewInput.Aggregates,
        undefined,
        viewInput.BypassCache,
        viewInput.DataSource
      );
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async RunViewsGeneric(
    viewInputs: (RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput)[],
    provider: DatabaseProviderBase,
    userPayload: UserPayload
  ) {
    const md = provider;
    const contextUser = this.GetUserFromPayload(userPayload);
    let params: RunViewGenericParams[] = [];
    for (const viewInput of viewInputs) {
      try {
        let viewInfo: MJUserViewEntityExtended | null = null;

        if (viewInput.ViewName) {
          viewInfo = this.safeFirstArrayElement(await this.findBy(provider, 'MJ: User Views', { Name: viewInput.ViewName }, userPayload.userRecord));
          if (viewInfo) {
            if (viewInput.EntityName && viewInput.EntityName.trim().toLowerCase() !== (viewInfo.Entity ?? '').trim().toLowerCase()) {
              throw new Error(`EntityName '${viewInput.EntityName}' does not match resolved User View entity '${viewInfo.Entity}'`);
            }
            viewInput.EntityName = viewInfo.Entity;
          }
        } else if (viewInput.ViewID) {
          viewInfo = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
          await viewInfo.Load(viewInput.ViewID);
          if (viewInfo) {
            if (viewInput.EntityName && viewInput.EntityName.trim().toLowerCase() !== (viewInfo.Entity ?? '').trim().toLowerCase()) {
              throw new Error(`EntityName '${viewInput.EntityName}' does not match resolved User View entity '${viewInfo.Entity}'`);
            }
            viewInput.EntityName = viewInfo.Entity;
          }
        } else if (viewInput.EntityName) {
          const entity = md.Entities.find((e) => e.Name === viewInput.EntityName);
          if (!entity) {
            throw new Error(`Entity ${viewInput.EntityName} not found in metadata`);
          }

          // only providing a few bits of data here, but it's enough to get the view to run
          viewInfo = {
            ID: '',
            Entity: viewInput.EntityName,
            EntityID: entity.ID,
            EntityBaseView: entity.BaseView,
          } as MJUserViewEntityExtended;
        } else {
          throw new Error('Unable to determine input type');
        }

        params.push({
          viewInfo,
          provider,
          extraFilter: viewInput.ExtraFilter,
          orderBy: viewInput.OrderBy,
          userSearchString: viewInput.UserSearchString,
          excludeUserViewRunID: viewInput.ExcludeUserViewRunID,
          overrideExcludeFilter: viewInput.OverrideExcludeFilter,
          saveViewResults: viewInput.EntityName ? false : viewInput.SaveViewResults,
          fields: viewInput.Fields,
          ignoreMaxRows: viewInput.IgnoreMaxRows,
          maxRows: viewInput.MaxRows,
          startRow: viewInput.StartRow,
          afterKey: viewInput.AfterKey
            ? CompositeKey.FromKeyValuePairs((viewInput.AfterKey as { KeyValuePairs: { FieldName: string; Value: string }[] }).KeyValuePairs)
            : undefined,
          excludeDataFromAllPriorViewRuns: viewInput.EntityName ? false : viewInput.ExcludeDataFromAllPriorViewRuns,
          forceAuditLog: viewInput.ForceAuditLog,
          auditLogDescription: viewInput.AuditLogDescription,
          resultType: viewInput.ResultType,
          userPayload,
          aggregates: viewInput.Aggregates,
          bypassCache: viewInput.BypassCache,
          dataSource: viewInput.DataSource,
        });
      } catch (err) {
        LogError(err);
        return null;
      }
    }

    let results: RunViewResult[] = await this.RunViewsGenericInternal(params);
    return results;
  }

  /**
   * What an entity event may carry to a CloudEvents sink or a log line: the whole row, or only the
   * primary key for an entity with an encrypted field the API may not decrypt (its own or inherited).
   * The sink has no reader to mask the row for, and the object holds that field decrypted.
   */
  protected EntityEventPayload(baseEntity: BaseEntity): Record<string, unknown> {
    const entityInfo = baseEntity.EntityInfo;
    if (!HidesEncryptedFieldsFromAPI(entityInfo)) {
      return baseEntity.GetAll();
    }
    return { PrimaryKey: entityInfo.PrimaryKeys.map((pk) => ({ FieldName: pk.Name, Value: baseEntity.Get(pk.Name) })) };
  }

  /**
   * The status message relayed for an entity event. The event's payload (a delete's is the whole
   * deleted row) is left out for an entity with an encrypted field the API may not decrypt.
   */
  protected EntityStatusMessage(event: BaseEntityEvent): string {
    const entityInfo = event.baseEntity.EntityInfo;
    return JSON.stringify({
      status: 'OK',
      type: 'EntityObjectStatusMessage',
      entityName: entityInfo.Name,
      primaryKey: event.baseEntity.PrimaryKey,
      message: HidesEncryptedFieldsFromAPI(entityInfo) ? undefined : event.payload,
    });
  }

  private static _priorEmittedData: {Entity: string, PKey: CompositeKey}[] = [];
  protected async EmitCloudEvent({ component, event, eventCode, args }: MJEvent) {
    if (ResolverBase._emit && event === MJEventType.ComponentEvent && eventCode === BaseEntity.BaseEventCode) {
      const extendedType = args instanceof BaseEntityEvent ? `.${args.type}` : '';
      const type = `MemberJunction.${event}${extendedType}`;
      const source = `${process.env.CLOUDEVENTS_SOURCE ?? 'MemberJunction'}`;
      const subject = args instanceof BaseEntityEvent ? args.baseEntity.EntityInfo.CodeName : undefined;
      const data = args?.baseEntity ? this.EntityEventPayload(args.baseEntity) : {};

      const cloudEvent = new CloudEvent({ type, source, subject, data });

      try {
        // check to see if the combination of Entity and pkey was already emitted, if so, Log that condtion next
        const pkey = args.baseEntity.PrimaryKeys as CompositeKey;
        const emittedData = { Entity: args.baseEntity.EntityInfo.Name, PKey: pkey };
        if (ResolverBase._priorEmittedData.find((e) => {
          if (e.Entity !== emittedData.Entity) return false;
          // if we get here compare the pkeys
          const pkey2 = e.PKey as CompositeKey;
          if (pkey.KeyValuePairs.length !== pkey2.KeyValuePairs.length) 
            return false;
          for (const kv of pkey.KeyValuePairs) {
            // find the match by field name
            const kv2 = pkey2.KeyValuePairs.find((k) => k.FieldName === kv.FieldName);
            if (!kv2 || kv2.Value !== kv.Value) 
              return false;
          }
          return true; // if we get here, all the keys matched
        })) {
          console.log(`IMPORTANT: CloudEvent already emitted for ${JSON.stringify(emittedData)}`);
        }

        LogStatus(`Emitting CloudEvent: ${JSON.stringify(cloudEvent)}`);
        const cloudeventTransportResponse = await ResolverBase._emit(cloudEvent, { headers: ResolverBase._cloudeventsHeaders });
        const cloudeventResponse = JSON.stringify(cloudeventTransportResponse);
        if (/error/i.test(cloudeventResponse)) {
          console.error('CloudEvent ERROR', cloudeventResponse);
        }
      } catch (e) {
        console.error('CloudEvent ERROR', JSON.stringify(e));
      }
    }
  }

  protected CheckUserReadPermissions(entityName: string, userPayload: UserPayload | null, provider?: IMetadataProvider) {
    const md = provider ?? new Metadata();
    const entityInfo = md.EntityByName(entityName);
    if (!userPayload) {
      throw new Error(`userPayload is null`);
    }

    // first check permissions, the logged in user must have read permissions on the entity to run the view
    if (entityInfo) {
      // Prefer the authenticated session's payload user WHEN it carries roles — that is the
      // authoritative per-session identity (and, for magic-link sessions, carries claims-based
      // synthesized roles that are deliberately NOT persisted to the shared UserCache). For
      // normal users the payload user IS the UserCache user, so this is a no-op; we only diverge
      // for per-session synthesized identities. Fall back to the cache lookup when the payload
      // user has no roles attached (older/edge auth paths).
      const payloadUser = this.GetUserFromPayload(userPayload);
      const userInfo = (payloadUser && payloadUser.UserRoles && payloadUser.UserRoles.length > 0)
        ? payloadUser
        : UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload.email.toLowerCase().trim());
      if (!userInfo) {
        throw new Error(`User ${userPayload.email} not found in metadata`);
      }

      const userPermissions = entityInfo.GetUserPermisions(userInfo);
      if (!userPermissions.CanRead) {
        throw new Error(`User ${userPayload.email} does not have read permissions on ${entityInfo.Name}`);
      }
    }
    else {
      throw new Error(`Entity not found in metadata`);
    }
  }

  /**
   * Checks API key scope authorization. Only performs check if request
   * was authenticated via API key (apiKeyHash present in userPayload).
   * For OAuth/JWT auth, this is a no-op.
   *
   * @param scopePath - The scope path (e.g., 'entity:read', 'agent:execute')
   * @param resource - The resource name (e.g., entity name, agent name)
   * @param userPayload - The user payload from context
   * @throws AuthorizationError if API key lacks required scope
   */
  protected async CheckAPIKeyScopeAuthorization(
    scopePath: string,
    resource: string,
    userPayload: UserPayload
  ): Promise<void> {
    // Skip scope check for OAuth/JWT auth (no API key)
    if (!userPayload.apiKeyHash) {
      return;
    }
    // One implementation for every transport: the REST routes run the same check.
    await AssertAPIKeyScopeForRequest(
      userPayload.apiKeyHash,
      scopePath,
      resource,
      this.GetUserFromPayload(userPayload),
      { endpoint: '/graphql', method: 'POST' }
    );
  }

  /**
   * SECURITY — GraphQL-boundary screen for one client-supplied SQL clause fragment.
   *
   * `ValidateUserProvidedSQLClause` still blocks stacked statements, DML, comments, UNION
   * and WAITFOR, and still permits SELECT (server-internal engines pass richer filters).
   * A keyword ban on SELECT/EXISTS at this boundary (#4253) broke first-party clients that
   * use `IN (SELECT … FROM <entity base view>)` — that is a legitimate ExtraFilter.
   *
   * This screen uses `@memberjunction/sql-parser` (same wrap as EDS `assertReadOnlyClause`):
   * wrap the fragment as a single SELECT, fail closed if it does not parse as a read, then
   * allow a FROM only when it is an entity **BaseView**. Base tables (`Meeting`, `__mj.User`)
   * and catalogs are rejected. Server-internal RunView callers get only the provider's
   * statement-separator check, which cannot refuse a legitimate filter.
   *
   * The screen is `ClientClauseScreen` in `@memberjunction/generic-database-provider`, shared
   * with the REST view routes, ad-hoc list sources, and the provider's saved-view checks.
   *
   * Before that parse, the fragment must be balanced on its own (`IsBalancedSQLFragment`). The
   * provider and the tenant hook splice it inside parentheses and AND their own filters after
   * it, so a fragment that closes those parentheses (`1=1) OR (1=1`) would leave row-level
   * security, API-key row filters and tenant scope on one side of an OR the caller controls.
   * The parse wraps the fragment in parentheses too, which is why it cannot catch this alone.
   * A backslash inside a quoted string or identifier is refused as well: the parser reads `\'`
   * inside a plain literal as an escaped quote, but SQL Server and PostgreSQL end the literal
   * there, so the text after it could be code that the parse-based checks never saw.
   *
   * RLS is applied by RunView as an outer WHERE around the entity being queried, not compiled
   * into the view, and RunView removes denied fields from its own result only. A subquery reads a
   * base view directly with neither, so the screen refuses one over any entity the user reads under
   * a row filter or with denied fields (`ClientClauseScreen.AssertUnscopedRead`), the queried
   * entity included.
   */
  protected assertClientClauseUsesEntityBaseViews(
    clause: string | undefined | null,
    label: string,
    provider?: IMetadataProvider,
    user?: UserInfo,
    options?: { LeaveUnparseableToProvider?: boolean; TargetEntity?: EntityInfo | null },
  ): void {
    if (!clause?.trim()) return;

    // The balance and backslash checks run before the shared screen: it parses the fragment
    // inside its own parentheses, so it cannot see a fragment that closes the parentheses the
    // provider and the tenant hook splice it into.
    const dialect = this.dialectForProvider(provider);
    if (SQLParser.HasStackedStatements(clause, dialect)) {
      throw MarkClientSafeRefusal(new Error(`Invalid ${label}: multiple statements are not permitted in client-supplied filters`));
    }
    const balance = IsBalancedSQLFragment(clause, dialect);
    if (!balance.IsBalanced) {
      throw MarkClientSafeRefusal(new Error(`Invalid ${label}: ${balance.Reason}`));
    }
    if (this.hasBackslashInQuotes(clause, dialect)) {
      throw MarkClientSafeRefusal(new Error(`Invalid ${label}: a backslash inside a quoted string or identifier is not permitted in client-supplied filters`));
    }

    ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, label, provider?.Entities ?? [], dialect, user, options);
  }

  /**
   * SECURITY — screen for a FULL client-supplied SQL statement (ad-hoc query path). In addition
   * to the SELECT-only validation the caller performs, every table reference must resolve to an
   * entity BaseView the acting user can read UNSCOPED. A reference is excluded only when it reads a
   * CTE that is in scope there (`StatementRelation.IsCTEReference`): unqualified, declared by its
   * own SELECT or an enclosing one, and matched by the dialect's identifier rules. A name reserved
   * for the SQL parser is refused before parsing (`ClientClauseScreen.AssertNoIdentifierAliasNames`).
   * Fails closed: no user, or an unresolvable reference, refuses.
   *
   * The references come from a walk of the whole parse tree
   * (`ClientClauseScreen.CollectStatementReads`). The statement is refused when that walk does not
   * account for every SELECT in the text, or when a FROM item names no table (a table function or
   * a row list).
   *
   * Entity CanRead is not unscoped base-view read authority: RunView narrows a granted read with
   * row-level security and denied-field projection, and raw SQL applies neither. Rather than try
   * to rewrite arbitrary SQL (joins, CTEs) to compose that policy, this refuses any entity that
   * carries a row filter or a denied field for the caller — those reads belong on RunView. For
   * the remaining entities CanRead genuinely means "every row and field of the view".
   */
  protected assertFullQueryUsesReadableEntityViews(
    sqlText: string,
    provider: IMetadataProvider | undefined,
    user: UserInfo | undefined,
    label = 'SQL',
  ): void {
    if (!user) {
      throw new Error(`Invalid ${label}: no acting user resolved for ad-hoc SQL — refusing`);
    }
    const dialect = this.dialectForProvider(provider);
    ClientClauseScreen.AssertNoIdentifierAliasNames(sqlText, dialect, label);
    const parser = new SQLParser(sqlText, dialect);
    if (!parser.IsValid || parser.HasWriteStatement || parser.StatementKind !== 'select') {
      throw new Error(`Invalid ${label}: not a safe read-only statement — refusing under uncertainty`);
    }
    if (this.astContainsWriteNode(parser.AST)) {
      throw new Error(`Invalid ${label}: write/DDL nested in a subquery is not permitted`);
    }
    const reads = ClientClauseScreen.CollectStatementReads(parser);
    ClientClauseScreen.AssertEverySelectAccountedFor(sqlText, dialect, reads, label);
    const allowed = this.entityBaseViewAllowList(provider);
    for (const relation of reads.Relations) {
      if (relation.IsCTEReference) continue;
      const entity = ClientClauseScreen.AssertRelationReadable(allowed, relation, label, user);
      if (entity) this.assertUnscopedRead(entity, user, label);
    }
  }

  /** Refuses an entity whose read is narrowed for this user; see `ClientClauseScreen.AssertUnscopedRead`. */
  private assertUnscopedRead(entity: EntityInfo, user: UserInfo, label: string): void {
    ClientClauseScreen.AssertUnscopedRead(entity, user, label);
  }

  /**
   * Applies {@link assertClientClauseUsesEntityBaseViews} to every client-supplied clause
   * a view request can carry that is actually a SQL fragment. GraphQL entry points
   * (RunViewByName, RunViewByID, RunDynamicView, RunViews) funnel through
   * RunViewGenericInternal / RunViewsGenericInternal.
   *
   * 🚨 `UserSearchString` is deliberately NOT screened here (#4392). It is not a clause — it is
   * the free text a person typed into a search box, and it never reaches SQL as a fragment.
   * `GenericDatabaseProvider.createViewUserSearchSQL` builds the predicate itself from
   * `IncludeInUserSearchAPI` metadata and lands the text only as a literal, doubling single
   * quotes and escaping LIKE metacharacters with an explicit `ESCAPE`. Running it through a
   * screen that parses its argument as SQL and fails closed rejected every term that is not
   * coincidentally valid SQL: `Marcus Chen` parses as nothing, `O'Leary` as an unterminated
   * literal — so essentially every real name search returned 0 rows.
   *
   * The provider-level denylist does NOT back this up — it was removed from `UserSearchString`
   * in the same change, for the same reason (it refused `Union Pacific`). What protects the value
   * is that it is never SQL: it reaches the database only as a quoted, quote-doubled literal.
   * The single place that is not true is a field carrying `UserSearchParamFormatAPI`, whose
   * admin-authored format may splice the term in unquoted; `createViewUserSearchSQL` re-applies
   * `ValidateUserProvidedSQLClause` for exactly those entities.
   *
   * Each `Aggregates[].expression` gets the same screen, except that text the parser cannot read
   * goes on to the provider, which refuses it per aggregate. The provider never runs the caller's
   * aggregate text: it runs the SQL that `CheckAggregateExpression` rebuilds from a single
   * aggregate call over the entity's columns, and refuses everything else per aggregate.
   *
   * `entityName` is the entity the view runs on. Its restricted columns are checked against the
   * filter and sort clauses ({@link ClientClauseScreen.AssertNoRestrictedColumns}).
   */
  protected screenClientViewClauses(
    clauses: {
      extraFilter?: string | null;
      orderBy?: string | null;
      userSearchString?: string | null;
      overrideExcludeFilter?: string | null;
      aggregates?: AggregateExpression[] | null;
    },
    provider: IMetadataProvider | undefined,
    user: UserInfo | undefined,
    entityName: string | null | undefined,
  ): void {
    const key = entityName?.trim().toLowerCase();
    const target = { TargetEntity: key ? provider?.Entities?.find((e) => e.Name.trim().toLowerCase() === key) : undefined };
    this.assertClientClauseUsesEntityBaseViews(clauses.extraFilter, 'ExtraFilter', provider, user, target);
    this.assertClientClauseUsesEntityBaseViews(clauses.orderBy, 'OrderBy', provider, user, target);
    this.assertClientClauseUsesEntityBaseViews(clauses.overrideExcludeFilter, 'OverrideExcludeFilter', provider, user, target);
    for (const aggregate of clauses.aggregates ?? []) {
      this.assertClientClauseUsesEntityBaseViews(aggregate?.expression, 'Aggregate', provider, user, { LeaveUnparseableToProvider: true });
    }
  }

  /**
   * True when a string literal or quoted identifier in `clause`, read the way the database reads
   * it, contains a backslash (see {@link assertClientClauseUsesEntityBaseViews}).
   */
  private hasBackslashInQuotes(clause: string, dialect: SQLParserDialect): boolean {
    return LexSQL(clause, dialect).some((t) => (t.Kind === 'string' || t.Kind === 'identifier') && t.Text.includes('\\'));
  }

  /** Write/DDL node walk shared with the clause screen; see `ClientClauseScreen.AstContainsWriteNode`. */
  private astContainsWriteNode(node: unknown): boolean {
    return ClientClauseScreen.AstContainsWriteNode(node);
  }

  private dialectForProvider(provider?: IMetadataProvider): SQLParserDialect {
    return ClientClauseScreen.DialectFor(provider);
  }

  /** The entity base-view allow-list for a provider's entities. */
  private entityBaseViewAllowList(provider?: IMetadataProvider): EntityBaseViewAllowList {
    return ClientClauseScreen.BuildEntityBaseViewAllowList(provider?.Entities ?? []);
  }

  /**
   * Optimized RunViewGenericInternal implementation with:
   * - Field filtering at source (Fix #7)
   * - Improved error handling (Fix #9)
   */
  protected async RunViewGenericInternal(
    provider: DatabaseProviderBase,
    viewInfo: MJUserViewEntityExtended,
    extraFilter: string,
    orderBy: string,
    userSearchString: string,
    excludeUserViewRunID: string | undefined,
    overrideExcludeFilter: string | undefined,
    saveViewResults: boolean | undefined,
    fields: string[] | undefined,
    ignoreMaxRows: boolean | undefined,
    excludeDataFromAllPriorViewRuns: boolean | undefined,
    forceAuditLog: boolean | undefined,
    auditLogDescription: string | undefined,
    resultType: string | undefined,
    userPayload: UserPayload | null,
    maxRows: number | undefined,
    startRow: number | undefined,
    aggregates?: AggregateExpression[],
    afterKey?: CompositeKey,
    bypassCache?: boolean,
    dataSource?: 'Live' | 'Materialized'
  ) {
    try {
      if (!viewInfo || !userPayload) return null;

      // Prefer the authenticated session's payload user — it is the authoritative per-request
      // identity and (for magic-link sessions) carries the per-session resource scope / synthesized
      // roles that drive RLS. The cached lookup is a fallback for paths where the payload user
      // isn't populated. For normal users the two are the same instance, so this is a no-op.
      const user = this.GetUserFromPayload(userPayload)
        ?? UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload?.email.toLowerCase().trim());
      if (!user) throw new Error(`User ${userPayload?.email} not found in metadata`);

      // SECURITY: GraphQL ExtraFilter may contain IN (SELECT … FROM <base view>).
      // Screen at this boundary: parse, reject writes, allow only entity BaseViews the
      // acting user can read (subqueries do not inherit the top entity's permission check).
      this.screenClientViewClauses(
        { extraFilter, orderBy, userSearchString, overrideExcludeFilter, aggregates },
        provider as unknown as IMetadataProvider,
        user,
        viewInfo.Entity,
      );

      // Check API key scope authorization for view operations
      await this.CheckAPIKeyScopeAuthorization('view:run', viewInfo.Entity, userPayload);

      const md = provider

      const entityInfo = md.Entities.find((e) => e.Name === viewInfo.Entity);
      if (!entityInfo) throw new Error(`Entity ${viewInfo.Entity} not found in metadata`);

      const rv = md as any as IRunViewProvider;

      // Determine result type
      let rt: 'simple' | 'entity_object' | 'count_only' = 'simple';
      if (resultType?.trim().toLowerCase() === 'count_only') {
        rt = 'count_only';
      }

      // Fix #7: Implement field filtering - preprocess fields for more efficient field selection
      // This is passed to RunView() which uses it to optimize the SQL query
      let optimizedFields = fields;
      if (fields?.length) {
        // Always ensure primary keys are included for proper record handling
        const primaryKeys = entityInfo.PrimaryKeys.map(pk => pk.Name);
        const missingPrimaryKeys = primaryKeys.filter(pk => 
          !fields.find(f => f.toLowerCase() === pk.toLowerCase())
        );
        
        if (missingPrimaryKeys.length) {
          optimizedFields = [...fields, ...missingPrimaryKeys];
        }
      }

      // Log aggregate request for debugging
      if (aggregates?.length) {
        LogStatus(`[ResolverBase] RunViewGenericInternal with aggregates: entityName=${viewInfo.Entity}, viewName=${viewInfo.Name}, aggregateCount=${aggregates.length}, aggregates=${JSON.stringify(aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      let result = await rv.RunView(
        {
          ViewID: viewInfo.ID,
          ViewName: viewInfo.Name,
          EntityName: viewInfo.Entity,
          ExtraFilter: extraFilter,
          OrderBy: orderBy,
          Fields: optimizedFields,  // Use optimized fields list
          UserSearchString: userSearchString,
          ExcludeUserViewRunID: excludeUserViewRunID,
          OverrideExcludeFilter: overrideExcludeFilter,
          SaveViewResults: saveViewResults,
          ExcludeDataFromAllPriorViewRuns: excludeDataFromAllPriorViewRuns,
          IgnoreMaxRows: ignoreMaxRows,
          MaxRows: maxRows,
          StartRow: startRow,
          AfterKey: afterKey,
          ForceAuditLog: forceAuditLog,
          AuditLogDescription: auditLogDescription,
          ResultType: rt,
          Aggregates: aggregates,
          BypassCache: bypassCache,
          DataSource: dataSource,
        },
        user
      ).catch((err: unknown) => ClientSafeViewFailure(err, viewInfo.Entity));
      result = ClientSafeViewResult(result, viewInfo.Entity);

      // Log aggregate results for debugging
      if (aggregates?.length) {
        LogStatus(`[ResolverBase] RunView result aggregate info: entityName=${viewInfo.Entity}, hasAggregateResults=${!!result?.AggregateResults}, aggregateResultCount=${result?.AggregateResults?.length || 0}, aggregateExecutionTime=${result?.AggregateExecutionTime}, aggregateResults=${JSON.stringify(result?.AggregateResults)}`);
      }

      // Process results for GraphQL transport.
      //
      // Map onto COPIES, never in place. `FieldMapper.MapFields` renames keys by
      // mutating (`obj[mapped] = obj[k]; delete obj[k]`), and these rows are the
      // provider's own result objects — which the server cache holds BY REFERENCE
      // under a reference-sharing storage provider. Mapping them in place rewrote
      // `__mj_CreatedAt` to the transport alias `_mj__CreatedAt` inside the live
      // cache, and because that cache is process-wide, one GraphQL response made
      // every later read hand back transport-shaped rows that `BaseEntity.SetMany`
      // rejects. `ArrayFilterEncryptedFieldsForAPI` mutates too, so it must also
      // see the copies. (FileResolver already maps a spread copy.)
      //
      // These copies are LOAD-BEARING, not merely defensive: LocalCacheManager now
      // deep-freezes cached rows (see ILocalStorageProvider.SharesReferences), so
      // mapping in place would throw rather than silently corrupt. `{ ...r }` is a
      // SHALLOW copy, which is sufficient here because the only post-map mutators
      // rename top-level keys and redact scalar fields — and the cache's freeze is
      // deep, so a nested value can no longer be reached through the copy either.
      const mapper = new FieldMapper();
      if (result?.Success && result.Results?.length) {
        result.Results = result.Results.map(r => mapper.MapFields({ ...r }));
        // Filter encrypted fields before sending to API client
        await this.ArrayFilterEncryptedFieldsForAPI(
          viewInfo.Entity,
          result.Results as Record<string, unknown>[],
          user
        );
      }

      return result;
    } catch (err) {
      // Fix #9: Improved error handling with structured logging
      const error = err as Error;
      LogError({
        service: 'RunView',
        operation: 'RunViewGenericInternal',
        error: error.message,
        entityName: viewInfo?.Entity,
        errorType: error.constructor.name,
        // Only include stack trace for non-validation errors
        stack: error.message?.includes('not found in metadata') ? undefined : error.stack
      });
      throw err;
    }
  }

  /**
   * Optimized implementation that:
   * 1. Fetches user info only once (fixes N+1 query)
   * 2. Processes views in parallel for independent operations
   * 3. Implements structured error logging
   */
  protected async RunViewsGenericInternal(params: RunViewGenericParams[]): Promise<RunViewResult[]> {
    try {
      // Skip processing if no params
      if (!params.length) return [];

      let md: IMetadataProvider | null = null;
      const rv = params[0].provider as any as IRunViewProvider;
      let runViewParams: RunViewParams[] = [];

      // Fix #1: Get user info only once for all queries
      let contextUser: UserInfo | null = null;
      if (params[0]?.userPayload?.email) {
        const userPayload = params[0].userPayload;
        const userEmail = userPayload.email.toLowerCase().trim();
        // Prefer the authenticated session's payload user — it is the authoritative per-request
        // identity and (for magic-link sessions) carries the per-session resource scope / synthesized
        // roles that drive RLS. The cached lookup is a fallback for paths where the payload user
        // isn't populated. For normal users the two are the same instance, so this is a no-op.
        const user = this.GetUserFromPayload(userPayload)
          ?? UserCache.Users.find(u => u.Email.toLowerCase().trim() === userEmail);
        if (!user) {
          throw new Error(`User ${userEmail} not found in metadata`);
        }
        contextUser = user;
      }

      // Create a map of entities to validate only once per entity
      const validatedEntities = new Set<string>();
      // Use the per-request provider that came in on params instead of `new Metadata()` so
      // multi-tenant servers resolve metadata against the request's own connection.
      md = params[0].provider as unknown as IMetadataProvider;

      // Transform parameters
      for (const param of params) {
        // SECURITY: same GraphQL-boundary BaseView screen as RunViewGenericInternal.
        this.screenClientViewClauses(
          {
            extraFilter: param.extraFilter,
            orderBy: param.orderBy,
            userSearchString: param.userSearchString,
            overrideExcludeFilter: param.overrideExcludeFilter,
            aggregates: param.aggregates,
          },
          md,
          contextUser ?? undefined,
          param.viewInfo?.Entity,
        );

        if (param.viewInfo) {
          // Validate entity only once per entity type
          const entityName = param.viewInfo.Entity;
          if (!validatedEntities.has(entityName)) {
            const entityInfo = md.EntityByName(entityName);
            if (!entityInfo) {
              throw new Error(`Entity ${entityName} not found in metadata`);
            }
            validatedEntities.add(entityName);
          }
        }

        // Determine result type
        let rt: 'simple' | 'entity_object' | 'count_only' = 'simple';
        if (param.resultType?.trim().toLowerCase() === 'count_only') {
          rt = 'count_only';
        }

        // Build parameters
        runViewParams.push({
          ViewID: param.viewInfo.ID,
          ViewName: param.viewInfo.Name,
          EntityName: param.viewInfo.Entity,
          ExtraFilter: param.extraFilter,
          OrderBy: param.orderBy,
          Fields: param.fields,
          UserSearchString: param.userSearchString,
          ExcludeUserViewRunID: param.excludeUserViewRunID,
          OverrideExcludeFilter: param.overrideExcludeFilter,
          SaveViewResults: param.saveViewResults,
          ExcludeDataFromAllPriorViewRuns: param.excludeDataFromAllPriorViewRuns,
          IgnoreMaxRows: param.ignoreMaxRows,
          MaxRows: param.maxRows,
          StartRow: param.startRow,
          AfterKey: param.afterKey,
          ForceAuditLog: param.forceAuditLog,
          AuditLogDescription: param.auditLogDescription,
          ResultType: rt,
          Aggregates: param.aggregates,
          BypassCache: param.bypassCache,
          DataSource: param.dataSource,
        });
      }

      // Fix #4: Run views in a single batch through RunViews
      const runViewResults: RunViewResult[] = await rv.RunViews(runViewParams, contextUser).catch((err: unknown) => {
        const failed = ClientSafeViewFailure(err);
        return runViewParams.map(() => failed);
      });

      // Process results
      const mapper = new FieldMapper();
      for (let i = 0; i < runViewResults.length; i++) {
        runViewResults[i] = ClientSafeViewResult(runViewResults[i], params[i]?.viewInfo?.Entity);
        const runViewResult = runViewResults[i];
        if (runViewResult?.Success && runViewResult.Results?.length) {
          // Copy-then-map, same reason as the single-view path above: these rows
          // are cache-held references and MapFields renames keys in place.
          runViewResult.Results = runViewResult.Results.map(r => mapper.MapFields({ ...r }));
          // Filter encrypted fields before sending to API client
          // Use the corresponding param's entity name
          const entityName = params[i]?.viewInfo?.Entity;
          if (entityName && contextUser) {
            await this.ArrayFilterEncryptedFieldsForAPI(
              entityName,
              runViewResult.Results as Record<string, unknown>[],
              contextUser
            );
          }
        }
      }

      return runViewResults;
    } catch (err) {
      // Fix #9: Structured error logging with less verbosity
      console.log(err);
      throw err;
    }
  }

  protected async createRecordAccessAuditLogRecord(provider: DatabaseProviderBase, userPayload: UserPayload, entityName: string, recordId: any): Promise<any> {
    try {
      const md = provider;
      const entityInfo = md.Entities.find((e) => e.Name.trim().toLowerCase() === entityName.trim().toLowerCase());
      if (!entityInfo) throw new Error(`Entity ${entityName} not found in metadata`);

      if (entityInfo.AuditRecordAccess) {
        // Prefer the per-session payload user (the actual actor for this request) over the cache lookup.
        const userInfo = this.GetUserFromPayload(userPayload)
          ?? UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload?.email.toLowerCase().trim());
        const auditLogTypeName = 'Record Accessed';
        const auditLogType = md.AuditLogTypes.find((a) => a.Name.trim().toLowerCase() === auditLogTypeName.trim().toLowerCase());

        if (!userInfo) throw new Error(`User ${userPayload?.email} not found in metadata`);
        if (!auditLogType) throw new Error(`Audit Log Type ${auditLogTypeName} not found in metadata`);

        return await this.createAuditLogRecord(provider, userPayload, null, auditLogTypeName, 'Success', null, entityInfo.ID, recordId);
      }
    } catch (e) {
      console.log(e);
    }
  }

  protected getRowLevelSecurityWhereClause(provider: DatabaseProviderBase, entityName: string, userPayload: UserPayload, type: EntityPermissionType, returnPrefix: string) {
    const md = provider;
    const entityInfo = md.Entities.find((e) => e.Name.trim().toLowerCase() === entityName.trim().toLowerCase());
    if (!entityInfo) throw new Error(`Entity ${entityName} not found in metadata`);
    // Prefer the authenticated session's payload user — it is the authoritative per-request identity
    // and (for magic-link sessions) carries the per-session resource scope / synthesized roles that
    // the RLS WHERE clause (e.g. {{ScopeResourceID}}) depends on. Cache lookup is the fallback.
    const user = this.GetUserFromPayload(userPayload)
      ?? UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload?.email.toLowerCase().trim());
    if (!user) throw new Error(`User ${userPayload?.email} not found in metadata`);

    return entityInfo.GetEffectiveRowFilterWhereClause(user, type, returnPrefix);
  }

  protected async createAuditLogRecord(
    provider: DatabaseProviderBase,
    userPayload: UserPayload,
    authorizationName: string | null,
    auditLogTypeName: string,
    status: string,
    details: string | null,
    entityId: string,
    recordId: any | null
  ): Promise<any> {
    try {
      const md = provider;
      // Prefer the per-session payload user (the actual actor for this request) over the cache lookup.
      const userInfo = this.GetUserFromPayload(userPayload)
        ?? UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload?.email.toLowerCase().trim());
      const authorization = authorizationName
        ? md.Authorizations.find((a) => a.Name.trim().toLowerCase() === authorizationName.trim().toLowerCase())
        : null;
      const auditLogType = md.AuditLogTypes.find((a) => a.Name.trim().toLowerCase() === auditLogTypeName.trim().toLowerCase());

      if (!userInfo) throw new Error(`User ${userPayload?.email} not found in metadata`);
      if (!auditLogType) throw new Error(`Audit Log Type ${auditLogTypeName} not found in metadata`);

      const auditLog = await md.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', userInfo); // must pass user context on back end as we're not authenticated the same way as the front end
      auditLog.NewRecord();
      auditLog.UserID = userInfo.ID;
      auditLog.AuditLogTypeID = auditLogType.ID;

      if (authorization) {
        auditLog.AuthorizationID = authorization.ID;
      }

      if (status?.trim().toLowerCase() === 'success') auditLog.Status = 'Success';
      else auditLog.Status = 'Failed';

      if (details) auditLog.Details = details;

      auditLog.EntityID = entityId;

      if (recordId) auditLog.RecordID = recordId;

      if (await auditLog.Save()) 
        return auditLog;
      else 
        throw new Error(`Error saving audit log record`);
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  protected safeFirstArrayElement<T = any>(arr: T[]) {
    if (arr && arr.length > 0) {
      return arr[0];
    }
    return null;
  }

  protected packageSPParam(paramValue: any, quoteString: string) {
    return paramValue === null || paramValue === undefined ? null : quoteString + paramValue + quoteString;
  }

  protected GetUserFromEmail(email: string): UserInfo | undefined {
    return UserCache.Users.find((u) => u.Email.toLowerCase().trim() === email.toLowerCase().trim());
  }
  protected GetUserFromPayload(userPayload: UserPayload): UserInfo | undefined {
    if (!userPayload) 
      return undefined;

    if (userPayload.userRecord)
      return userPayload.userRecord; // if we have a user record, use that directly

    if (!userPayload.email) 
      return undefined;

    return UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload.email.toLowerCase().trim());
  }

  public get MJCoreSchema(): string {
    return Metadata.Provider.ConfigData.MJCoreSchemaName; // global-provider-ok: process-wide config (schema name) read once at module level
  }

  /**
   * Publishes a CACHE_INVALIDATION event to connected browser clients after a successful
   * entity save or delete. Includes the originSessionId so the originating browser can
   * skip redundant re-fetches (it already handled the event locally).
   *
   * The row itself rides along ONLY for entities opted in via
   * `cacheSettings.recordDataBroadcastEntities` — this event reaches every connected client
   * unfiltered, so the row would otherwise be readable by sessions that could not read the record.
   */
  protected PublishCacheInvalidation(entityObject: BaseEntity, action: 'save' | 'delete', userPayload: UserPayload): void {
    const entityName = entityObject.EntityInfo.Name;
    PubSubManager.Instance.Publish(CACHE_INVALIDATION_TOPIC, {
      entityName,
      primaryKeyValues: JSON.stringify(entityObject.PrimaryKey.KeyValuePairs),
      action,
      sourceServerId: MJGlobal.Instance.ProcessUUID,
      timestamp: new Date(),
      originSessionId: userPayload?.sessionId || null,
      recordData:
        action === 'save' && MayBroadcastRecordData(entityName, entityObject.EntityInfo)
          ? JSON.stringify(entityObject.GetAll())
          : undefined,
    });
  }

  /**
   * Publishes a push-status update to the client on {@link PUSH_STATUS_UPDATES_TOPIC}, stamping the
   * authenticated owner's user ID from `userPayload` so the subscription filter can bind delivery
   * to identity (see B49 / `statusUpdatesFilter`). The ergonomic wrapper every resolver should use
   * instead of calling `pubSub.publish` on the topic directly — it makes omitting identity
   * impossible. Non-resolver publishers (services, the liveness heartbeat) call the shared
   * `publishStatusUpdate()` function directly with an explicit `ownerUserId`.
   */
  protected PublishStatusUpdate(pubSub: PubSubEngine, sessionId: string, message: string | undefined, userPayload: UserPayload): void {
    publishStatusUpdate(pubSub, {
      sessionId,
      ownerUserId: userPayload?.userRecord?.ID ?? '',
      message,
    });
  }

  protected ListenForEntityMessages(entityObject: BaseEntity, pubSub: PubSubEngine, userPayload: UserPayload) {
    // The unique key is set up for each entity object via it's primary key to ensure that we only have one listener at most for each unique
    // entity in the system. This is important because we don't want to have multiple listeners for the same entity as it could
    // cause issues with multiple messages for the same event.
    const uniqueKey = entityObject.EntityInfo.Name;

    if (!this.EventSubscriptions.has(uniqueKey)) {
      // listen for events from the entityObject in case it is a long running task and we can push messages back to the client via pubSub
      LogDebug(`ResolverBase.ListenForEntityMessages: About to call MJGlobal.Instance.GetEventListener() to get the event listener subscription for ${uniqueKey}`);
      const theSub = MJGlobal.Instance.GetEventListener(false).subscribe(async (event: MJEvent) => {
        if (event) {
          const baseEntity = <BaseEntity>event.args?.baseEntity;

          // Only process events for the entity type this subscription was created for
          // This prevents duplicate CloudEvents when multiple entity types have active subscriptions
          if (baseEntity?.EntityInfo?.Name !== uniqueKey) {
            return;
          }

          const baseEntityValues = this.EntityEventPayload(baseEntity);
          const eventToLog = { entityName: entityObject.EntityInfo.Name, baseEntity: baseEntityValues, event: event.event, eventCode: event.eventCode };
          LogDebug(`ResolverBase.ListenForEntityMessages: Received Event from within MJGlobal.Instance.GetEventListener() callback. Will call EmitCloudEvent() next\nEvent data:\n${JSON.stringify(eventToLog)}`);
          await this.EmitCloudEvent(event);
          LogDebug(`ResolverBase.ListenForEntityMessages: EmitCloudEvent() completed successfully`);  

          if (event.args && event.args instanceof BaseEntityEvent) {
            // message from our entity object, relay it to the client
            LogDebug('ResolverBase.ListenForEntityMessages: About to publish PUSH_STATUS_UPDATES_TOPIC');
            this.PublishStatusUpdate(pubSub, userPayload.sessionId, this.EntityStatusMessage(event.args), userPayload);
          }
        }
      });
      this.EventSubscriptions.set(uniqueKey, theSub);
    }
  }

  /**
   * IS-A PROMOTION over the wire: an EXISTING parent record gaining a subtype — an Animal that is
   * now also a Dog. It arrives as the CHILD's create mutation carrying the existing parent's
   * primary key, because in IS-A the shared key is the relationship and the child has no key of
   * its own to mint. `NewRecord()` has just reset the whole chain to "new", so left alone the
   * parent would save as a CREATE: a second copy of a row that already exists (a unique-constraint
   * violation at best, a silently duplicated parent at worst).
   *
   * When a child create carries a complete primary key, bind the new child to the existing parent
   * row with `AttachToParent` (#3825): it loads the parent chain, so the parent saves as an UPDATE
   * and only the child is INSERTed. A key that matches no row leaves the fresh chain exactly as
   * `NewRecord()` built it — the ordinary whole-chain create. A non-IS-A entity, or a create with
   * no key, never gets past the guards.
   *
   * @returns true when the child was attached to an existing parent row.
   */
  protected async attachToExistingParentIfPromotion(entityObject: BaseEntity, input: Record<string, unknown>): Promise<boolean> {
    if (!entityObject.EntityInfo.IsChildType) {
      return false;
    }
    const key = this.primaryKeyFromInput(entityObject.EntityInfo, input);
    if (!key) {
      return false;
    }
    const attached = await entityObject.AttachToParent(key);
    if (!attached) {
      // No parent row under that key: this is a whole-chain create on the CALLER's key (the
      // client mints the shared key at the root and sends it, so honoring it keeps the client's
      // in-memory chain and the stored rows on one key). AttachToParent restored the fresh chain,
      // but the root's ReadOnly key slot is no longer writable — a later SetMany would silently
      // keep the server-minted value — so re-seed the chain with the supplied key explicitly.
      entityObject.NewRecord(key);
    }
    return attached;
  }

  /**
   * The entity's primary key as supplied on a mutation input, or null when any part of it is
   * missing. Composite keys are all-or-nothing: a half-specified key identifies nothing. An empty
   * string counts as missing, the same as null — it is never a valid key value, and a GUID or
   * string key that is "" identifies no row, so the create proceeds as a whole-chain create rather
   * than failing the lookup. A malformed non-empty key (e.g. a non-GUID for a uniqueidentifier)
   * is NOT swallowed: the load throws and the mutation fails loudly.
   */
  protected primaryKeyFromInput(entityInfo: EntityInfo, input: Record<string, unknown>): CompositeKey | null {
    const pairs: KeyValuePair[] = [];
    for (const pk of entityInfo.PrimaryKeys) {
      const value = input[pk.Name] ?? input[pk.CodeName];
      if (value === null || value === undefined || value === '') {
        return null;
      }
      pairs.push(new KeyValuePair(pk.Name, value));
    }
    return pairs.length > 0 ? CompositeKey.FromKeyValuePairs(pairs) : null;
  }

  protected async CreateRecord(entityName: string, input: any, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    // Check API key scope authorization for entity create operations
    await this.CheckAPIKeyScopeAuthorization('entity:create', entityName, userPayload);

    // Reverse-map GraphQL field names (e.g. _mj__*) back to entity CodeNames (e.g. __mj_*)
    input = this.ReverseMapInputFieldNames(input);

    if (await this.BeforeCreate(provider, input)) {
      // fire event and proceed if it wasn't cancelled
      const entityObject = await provider.GetEntityObject(entityName, this.GetUserFromPayload(userPayload));
      entityObject.NewRecord();
      // Strip the RestoreContext___ blob from the field assignments — it's
      // metadata for the upcoming Save(), not a field on the record.
      const fieldsForSet: Record<string, unknown> = {};
      for (const key of Object.keys(input)) {
        if (key !== 'RestoreContext___') fieldsForSet[key] = input[key];
      }
      // IS-A promotion: bind the new child to its EXISTING parent row BEFORE the field
      // assignments, so values the client sent for parent fields land on the loaded parent
      // (as an update) instead of being wiped by the load.
      await this.attachToExistingParentIfPromotion(entityObject, fieldsForSet);
      entityObject.SetMany(fieldsForSet);

      // Reconstruct the client-side restore context, if any, on this server
      // entity so the data provider writes the lineage columns on Save().
      this.applyRestoreContext(entityObject, input);

      this.ListenForEntityMessages(entityObject, pubSub, userPayload);

      // Pass the transactionScopeId from the user payload to the save operation
      if (await entityObject.Save()) {
        // save worked, fire the AfterCreate event and then return all the data
        await this.AfterCreate(provider, input); // fire event
        // Cache invalidation is now handled globally by the MJGlobal listener in index.ts
        const contextUser = this.GetUserFromPayload(userPayload);
        // MapFieldNamesToCodeNames now handles encryption filtering as well
        return await this.MapFieldNamesToCodeNames(entityName, entityObject.GetAll(), contextUser);
      }
      // save failed, throw error with message
      else {
        // The message is the prose a toast shows; `validationErrors` is the same refusal with its
        // field names intact, so the client can paint the fields a server-side ValidateAsync named.
        throw MarkClientSafeRefusal(new GraphQLError(entityObject.LatestResult?.CompleteMessage ?? 'Unknown error creating record', {
          extensions: RefusalExtensions('CREATE_ENTITY_ERROR', entityName, entityObject.LatestResult),
        }));
      }
    } else return null;
  }

  // Before/After CREATE Event Hooks for Sub-Classes to Override
  protected async BeforeCreate(provider: DatabaseProviderBase, input: any): Promise<boolean> {
    return true;
  }
  protected async AfterCreate(provider: DatabaseProviderBase, input: any) {}

  protected async UpdateRecord(entityName: string, input: any, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    // Check API key scope authorization for entity update operations
    await this.CheckAPIKeyScopeAuthorization('entity:update', entityName, userPayload);

    // Reverse-map GraphQL field names (e.g. _mj__*) back to entity CodeNames (e.g. __mj_*)
    input = this.ReverseMapInputFieldNames(input);

    if (await this.BeforeUpdate(provider, input)) {
      // fire event and proceed if it wasn't cancelled
      const userInfo = this.GetUserFromPayload(userPayload);
      const entityObject = await provider.GetEntityObject(entityName, userInfo);
      const entityInfo = entityObject.EntityInfo;
      const clientNewValues = {};
      Object.keys(input).forEach((key) => {
        // Skip metadata blobs that aren't actual entity fields.
        if (key !== 'OldValues___' && key !== 'RestoreContext___') {
          clientNewValues[key] = input[key];
        }
      });

      // Field-level security: any value the client sends for a field it cannot READ is
      // fabricated by construction (the field was stripped from every payload the client ever
      // received), so strip such values before anything applies them. When any field is
      // denied we also force the truth-load branch below — client OldValues for denied fields
      // are equally fabricated, so hydrating from them (the no-DB-load path) would write
      // fabricated state into the denied columns on save.
      const hasDeniedReadFields = this.StripDeniedReadFieldsFromClientInput(entityInfo, userInfo, input, clientNewValues);
      // The audit-trail equivalent. Its `true` matters most on THIS entity: 'MJ: Record Changes'
      // has TrackRecordChanges off, so without it a client sending OldValues takes the branch below
      // that hydrates from those values — never loading what the database actually holds.
      const hasNarrowedAuditPayload = this.StripRecordChangePayloadFromClientInput(entityInfo, userInfo, input, clientNewValues);

      if (this.MustLoadTruthFromDatabase(entityInfo, input, hasDeniedReadFields, hasNarrowedAuditPayload, userPayload.userRecord)) {
        // We get here because the entity tracks record changes, OR the client did not provide OldValues,
        // OR field-level security is in play — in every case we need the true old values from the DB
        const cKey = new CompositeKey(
          entityInfo.PrimaryKeys.map((pk) => {
            return {
              FieldName: pk.Name,
              Value: input[pk.CodeName],
            };
          })
        );

        if (await LoadRecordPassingReadHooks(entityObject, cKey, userInfo)) {
          // load worked, now, only IF we have OldValues, we need to check them against the values in the DB we just loaded.
          if (input.OldValues___) {
            // we DO have OldValues, so we need to do a more in depth analysis
            await this.TestAndSetClientOldValuesToDBValues(input, clientNewValues, entityObject, userInfo);
          } else {
            // no OldValues, so we can just set the new values from input
            entityObject.SetMany(input);
          }
        } else {
          // Use a generic message to avoid leaking whether a record exists — distinguishing
          // "not found" from "access denied" would let an attacker enumerate valid record IDs.
          throw new GraphQLError(`Record not found or access denied`, {
            extensions: { code: 'LOAD_ENTITY_ERROR', entityName },
          });
        }
      } else {
        // we get here if we are NOT tracking changes and we DO have OldValues, so we can load from them
        const oldValues = {};
        // for each item in the oldValues array, add it to the oldValues object
        input.OldValues___?.forEach((item) => (oldValues[item.Key] = item.Value));

        // 1) load the old values, this will be the initial state of the object
        await entityObject.LoadFromData(oldValues);

        // 2) set the new values from the input, not including the OldValues property
        entityObject.SetMany(clientNewValues);
      }

      // Reconstruct the client-side restore context, if any, on this server
      // entity so the data provider writes the lineage columns on Save().
      this.applyRestoreContext(entityObject, input);

      this.ListenForEntityMessages(entityObject, pubSub, userPayload);

      if (await entityObject.Save()) {
        // save worked, fire afterevent and return all the data
        await this.AfterUpdate(provider, input); // fire event
        // Cache invalidation is now handled globally by the MJGlobal listener in index.ts

        // MapFieldNamesToCodeNames now handles encryption filtering as well
        return await this.MapFieldNamesToCodeNames(entityName, entityObject.GetAll(), userInfo);
      } else {
        // CompleteMessage, not Message. A validation refusal puts its reasons in `Errors` and leaves
        // `Message` unset, so reading `Message` here fell through to 'Unknown error' and discarded
        // every field-named explanation the entity had just produced. CreateRecord already read
        // CompleteMessage; this path did not, which is why the SAME rule on the SAME entity explained
        // itself on a create and said nothing on an update. CompleteMessage is a strict superset — it
        // starts from `Message`, then appends `Error` and `Errors` — so nothing previously reported is
        // lost, and it still yields undefined when there is genuinely nothing to say, leaving the
        // fallback below to fire rather than showing the user a blank error.
        throw MarkClientSafeRefusal(new GraphQLError(entityObject.LatestResult?.CompleteMessage ?? 'Unknown error', {
          extensions: RefusalExtensions('SAVE_ENTITY_ERROR', entityName, entityObject.LatestResult),
        }));
      }
    } else
      throw new GraphQLError('Save Canceled by BeforeSave() handler in ResolverBase', {
        extensions: { code: 'SAVE_ENTITY_ERROR', entityName },
      });
  }
  
  /**
   * Whether `UpdateRecord` must hydrate the entity from the DATABASE rather than from the
   * client's `OldValues___`.
   *
   * The `OldValues___` path exists as an optimization: when nothing needs the true prior state,
   * the client already holds it and a round trip is wasted. Each condition below is a reason
   * that assumption fails.
   *
   * `EnableFieldLevelSecurity` is the security-critical one, and it is NOT redundant with
   * `hasDeniedReadFields`. That flag reports READ denials, and the canonical FLS configuration is
   * Read Allow + Update Deny — which leaves it false. Such a caller would be hydrated from its own
   * `OldValues___`, and a value it supplies there for an update-denied field arrives through
   * `LoadFromData`, which the `EntityField` setter records as that field's INITIAL value. The
   * field is therefore not dirty, `BaseEntity.CheckFieldLevelUpdatePermissions` only rejects
   * `field.Dirty && denied`, and `GenerateSaveSQL` sends every `IsSPParameter` field regardless of
   * dirtiness (it skips only `NotLoaded`). The fabricated value reached `spUpdate` having passed
   * every check: pinning a value in `OldValues___` was a write to a field the caller may not write.
   *
   * Forcing the truth-load closes that rather than relocating it. The entity is hydrated by
   * `InnerLoad` from the real row, and `TestAndSetClientOldValuesToDBValues` reads the client's
   * OldValues only to detect concurrent-edit overlap before ending in `SetMany(clientNewValues)` —
   * it never applies them to the entity. An update-denied field can then only become dirty by being
   * named in the mutation input itself, which is precisely the case that check does catch.
   *
   * Ordered so the boolean flag is evaluated last: the extra load lands only on entities that have
   * the feature switched on, which is almost none of them.
   *
   * `MJ: Data Context Items` always loads from the database: its server class lets only an
   * administrator save an item that holds SQL, and decides that from the item's `Type` and `SQL`.
   * Hydrated from OldValues, a client could leave both out, and the stored procedure would keep the
   * stored SQL item while the rule saw none. See {@link ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW}.
   */
  protected MustLoadTruthFromDatabase(
    entityInfo: EntityInfo,
    input: { OldValues___?: Array<{ Key: string; Value: unknown }> },
    hasDeniedReadFields: boolean,
    hasNarrowedAuditPayload: boolean,
    user?: UserInfo
  ): boolean {
    return (
      entityInfo.TrackRecordChanges ||
      IsTenantWriteScoped(entityInfo) ||
      // A tenant-bearing operation outside the HTTP middleware must also use stored truth.
      (!!user?.TenantContext && !CurrentTenantWritePolicy()) ||
      ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW.has(entityInfo.Name.trim().toLowerCase()) ||
      !input.OldValues___ ||
      hasDeniedReadFields ||
      hasNarrowedAuditPayload ||
      entityInfo.EnableFieldLevelSecurity ||
      ReadHooksApplyTo(entityInfo.Name)
    );
  }

  /**
   * Field-level security guard for the update path.
   *
   * Every denied-read field is stripped — new values AND OldValues. A field the user cannot
   * read was absent from every payload that client ever received, so any value coming back for
   * it is the transport's invention rather than user intent, and applying it would silently
   * overwrite the real column. Stripping is what makes "load a record, edit an unrelated field,
   * save" safe for a restricted user.
   *
   * There is no split by update permission: Read is required for Update, so a user denied read
   * is denied update too and denied-read ∩ denied-update is just denied-read.
   *
   * Silent narrowing, not rejection — consistent with the output projection the client already
   * experiences, and with the ambiguous-error rule (naming the field would confirm it exists
   * and is restricted).
   *
   * Returns true when the user has a non-empty denied-read set on this entity. The caller
   * must then hydrate the entity from the DATABASE (never from client OldValues), so denied
   * fields hold true values that an omitted key leaves untouched.
   */
  protected StripDeniedReadFieldsFromClientInput(
    entityInfo: EntityInfo,
    userInfo: UserInfo,
    input: { OldValues___?: Array<{ Key: string; Value: unknown }> } & Record<string, unknown>,
    clientNewValues: Record<string, unknown>
  ): boolean {
    if (!entityInfo.EnableFieldLevelSecurity || !userInfo) {
      return false;
    }
    const deniedReadNames = entityInfo.GetDeniedReadFields(userInfo);
    if (deniedReadNames.size === 0) {
      return false;
    }

    // Input keys are entity CodeNames (post ReverseMapInputFieldNames); the denied set holds
    // lowercased field Names — bridge via the field metadata once.
    const deniedReadCodeNames = new Set<string>();
    for (const field of entityInfo.Fields) {
      if (deniedReadNames.has(field.Name.trim().toLowerCase())) {
        deniedReadCodeNames.add(field.CodeName.trim().toLowerCase());
      }
    }

    const stripped: string[] = [];
    for (const key of Object.keys(clientNewValues)) {
      if (deniedReadCodeNames.has(key.trim().toLowerCase())) {
        delete clientNewValues[key];
        delete input[key];
        stripped.push(key);
      }
    }
    if (Array.isArray(input.OldValues___)) {
      input.OldValues___ = input.OldValues___.filter(
        (item) => !deniedReadCodeNames.has(String(item.Key).trim().toLowerCase())
      );
    }
    if (stripped.length > 0) {
      LogDebug(
        `[FieldSecurity] UpdateRecord on '${entityInfo.Name}' for user ${userInfo.Email}: ` +
          `stripped client-sent value(s) for denied-read field(s) ${stripped.join(', ')}`
      );
    }
    return true;
  }

  /**
   * Refuses a client-sent `MJ: Record Changes` payload column from a caller who carries field
   * denials, and forces the update onto the load-truth-from-DB branch.
   *
   * This is the write half of the audit-trail projection, and without it that projection would
   * itself destroy audit history. A restricted caller is served a NARROWED `ChangesJSON` /
   * `FullRecordJSON` and no `ChangesDescription`. Those values hydrate a client-side entity as
   * ordinary loaded values, and `GenerateSaveSQL` writes EVERY `IsSPParameter` field rather than
   * only dirty ones — so a user who edits `Comments` on that record and saves would silently
   * overwrite the stored payload with the narrowed one they were shown. The row would keep looking
   * like a complete audit entry while the pruned fields were gone for everyone, permanently.
   *
   * The rule is the one field security already applies elsewhere: **a value a client could not
   * have seen in full is not user intent, it is a transport artifact, and it is ignored.** Here
   * that is widened from "fields the caller cannot read" to "the audit payload of a caller who
   * carries any denial", because the column is readable — it is its CONTENTS that were narrowed,
   * and which row's target entity did the narrowing is not knowable from the input alone.
   *
   * Returning true routes the caller through `InnerLoad`, so the stored values are restored from
   * the database before the save. Legitimate payload writes are unaffected: they happen
   * server-side (`SnapshotBuilder`, replay) and never through this resolver.
   */
  protected StripRecordChangePayloadFromClientInput(
    entityInfo: EntityInfo,
    userInfo: UserInfo,
    input: { OldValues___?: Array<{ Key: string; Value: unknown }> } & Record<string, unknown>,
    clientNewValues: Record<string, unknown>,
    provider?: IMetadataProvider
  ): boolean {
    if (!userInfo || !RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo)) {
      return false;
    }
    const md = provider ?? new Metadata();
    if (!new RecordChangeFieldSecurityProjector(md, userInfo).CallerCarriesAnyDenial()) {
      return false; // this caller was served the payload whole, so what they send back is theirs
    }

    const payloadKeys = new Set(RecordChangePayloadFields.map((f) => f.toLowerCase()));
    const stripped: string[] = [];
    for (const key of Object.keys(clientNewValues)) {
      if (payloadKeys.has(key.trim().toLowerCase())) {
        delete clientNewValues[key];
        delete input[key];
        stripped.push(key);
      }
    }
    // OldValues too: a narrowed payload in the client's old values is not what the database holds,
    // so leaving it would read as a concurrent-edit conflict on a field nobody edited.
    if (Array.isArray(input.OldValues___)) {
      input.OldValues___ = input.OldValues___.filter((item) => !payloadKeys.has(String(item.Key).trim().toLowerCase()));
    }
    if (stripped.length > 0) {
      LogDebug(
        `[FieldSecurity] UpdateRecord on '${entityInfo.Name}' for user ${userInfo.Email}: ` +
          `ignored client-sent audit payload column(s) ${stripped.join(', ')} — the caller carries field ` +
          `denials, so the value they hold may be a narrowed projection rather than the stored one`
      );
    }
    // True even when nothing was stripped: the DB truth-load is what guarantees the payload the
    // save writes is the stored one, and a client that sent no payload key at all would otherwise
    // fall through to the OldValues branch and write whatever it did send.
    return true;
  }

  /**
   * Copies save-conflict diagnostic entries with every encrypted field's values replaced by
   * the sentinel, so the console, the error log, and `MJ: Error Logs` never hold a secret.
   */
  private redactEncryptedConflictValues<TValue>(
    entityInfo: EntityInfo,
    entries: ReadonlyArray<ConflictDiagnosticEntry<TValue>>,
  ): ConflictDiagnosticEntry<TValue | string>[] {
    return entries.map((entry) => {
      const field = entityInfo.Fields.find((f) => f.CodeName === entry.FieldName || f.Name === entry.FieldName);
      if (!field?.Encrypt) {
        return entry;
      }
      const redacted: ConflictDiagnosticEntry<TValue | string> = { FieldName: entry.FieldName };
      if ('ClientOldValue' in entry) redacted.ClientOldValue = ENCRYPTED_SENTINEL;
      if ('ClientNewValue' in entry) redacted.ClientNewValue = ENCRYPTED_SENTINEL;
      if ('DBValue' in entry) redacted.DBValue = ENCRYPTED_SENTINEL;
      return redacted;
    });
  }

  /**
   * This routine compares the OldValues property in the input object to the values in the DB that we just loaded. If there are differences, we need to check to see if the client
   * is trying to update any of those fields (e.g. overlap). If there is overlap, we throw an error. If there is no overlap, we can proceed with the update even if the DB Values
   * and the ClientOldValues are not 100% the same, so long as there is no overlap in the specific FIELDS that are different.
   *
   * ASSUMES: input object has an OldValues___ property that is an array of Key/Value pairs that represent the old values of the record that the client is trying to update.
   */
  protected async TestAndSetClientOldValuesToDBValues(input: any, clientNewValues: any, entityObject: BaseEntity, contextUser: UserInfo) {
    // we have OldValues, so we need to compare them to the values we just loaded from the DB
    const clientOldValues = {};
    // for each item in the oldValues array, add it to the clientOldValues object
    input.OldValues___.forEach((item) => {
      // we need to do a quick transform on the values to make sure they match the TS Type for the given field because item.Value will always be a string
      const field = entityObject.EntityInfo.Fields.find((f) => f.CodeName === item.Key);
      let val = item.Value;
      if ((val === null || val === undefined) && field.DefaultValue !== null && field.DefaultValue !== undefined && !field.AllowsNull)
        val = field.DefaultValue; // set default value as the field was never set and it does NOT allow nulls

      if (field) {
        switch (field.TSType) {
          case EntityFieldTSType.Number:
            if (val == null && val == undefined) {
              val = null;
            }
            else {
              let typeLowered = (field.Type as string).toLowerCase();

              switch (typeLowered) {
                case 'int':
                case 'smallint':
                case 'bigint':
                case 'tinyint':
                  val = parseInt(val);
                  break;
                case 'money':
                case 'smallmoney':
                case 'decimal':
                case 'numeric':
                case 'float':
                  val = parseFloat(val);
                  break;
                default:
                  val = parseFloat(val);
                  break;
              }
            }
            break;
          case EntityFieldTSType.Boolean:
            val = val === null || val === undefined || val === 'false' || val === '0' || parseInt(val) === 0 ? false : true;
            break;
          case EntityFieldTSType.Date:
            // first, if val is a string and it is actually a number (milliseconds since epoch), convert it to a number.
            if (val !== null && val !== undefined && val.toString().trim() !== '' && !isNaN(val)) val = parseInt(val);

            val = val !== null && val !== undefined ? new Date(val) : null;
            break;
          default:
            break; // already a string
        }
      }
      clientOldValues[item.Key] = val;
    });

    // clientOldValues now has all of the oldValues the CLIENT passed us. Now we need to build the same kind of object
    // with the DB values
    const dbValues = entityObject.GetAll();

    // now we need to compare clientOldValues and dbValues and have a new array that has entries for any differences and have FieldName, clientOldValue and dbValue as properties
    const dbDifferences: ConflictDiagnosticEntry[] = [];
    Object.keys(clientOldValues).forEach((key) => {
      const f = entityObject.EntityInfo.Fields.find((f) => f.CodeName === key);
      let different = false;
      switch (typeof clientOldValues[key]) {
        case 'number':
          different = clientOldValues[key] !== dbValues[key];
          break;
        case 'boolean':
          different = clientOldValues[key] !== dbValues[key];
          break;
        case 'object':
          if (clientOldValues[key] instanceof Date) {
            const clientDate = clientOldValues[key] as Date;
            const dbDate = dbValues[key];
            if (dbDate == null || !(dbDate instanceof Date)) {
              different = true;
            } else if (clientDate.getTime() !== dbDate.getTime()) {
              // Check if this is a datetime/datetime2 field with only a timezone hour shift
              const sqlType = f?.SQLFullType?.trim().toLowerCase() || '';
              if (sqlType !== 'datetimeoffset' && IsOnlyTimezoneShift(clientDate, dbDate)) {
                console.warn(
                  `Timezone hour shift detected on field "${key}" (${sqlType || 'datetime'}). ` +
                  `Client: ${clientDate.toISOString()}, DB: ${dbDate.toISOString()}. ` +
                  `Consider using datetimeoffset to avoid timezone ambiguity.`
                );
                different = false; // Allow timezone shifts through for non-datetimeoffset fields
              } else {
                different = true;
              }
            }
          } else if (clientOldValues[key] === null) {
            different = dbValues[key] !== null;
          }
          break;
        default:
          different = clientOldValues[key] !== dbValues[key];
          break;
      }
      if (different && f && !f.ReadOnly) {
        // only include updateable fields
        dbDifferences.push({
          FieldName: key,
          ClientOldValue: clientOldValues[key],
          DBValue: dbValues[key],
        });
      }
    });

    if (dbDifferences.length > 0) {
      // now we have an array of any dbDifferences with length > 0, between the clientOldValues and the dbValues, we need to check to see if any of the differences are on fields that the client is trying to update
      // first step is to get clientNewValues into an object that is like clientOldValues, get the diff and then compare that diff to the differences array that shows diff between DB and ClientOld
      const clientDifferences: ConflictDiagnosticEntry[] = [];
      Object.keys(clientOldValues).forEach((key) => {
        const f = entityObject.EntityInfo.Fields.find((f) => f.CodeName === key);
        if (clientOldValues[key] !== clientNewValues[key] && f && f.AllowUpdateAPI && !f.IsPrimaryKey) {
          // only include updateable fields
          clientDifferences.push({
            FieldName: key,
            ClientOldValue: clientOldValues[key],
            ClientNewValue: clientNewValues[key],
          });
        }
      });

      // now we have clientDifferences which shows what the client thinks they are changing. And, we have the dbDifferences array that shows changes between the clientOldValues and the dbValues
      // if there is ANY overlap in the FIELDS that appear in both arrays, we need to log a warning but allow the save to continue
      const overlap = clientDifferences.filter((cd) => dbDifferences.find((dd) => dd.FieldName === cd.FieldName));
      if (overlap.length > 0) {
        const entityInfo = entityObject.EntityInfo;
        const shownClientDifferences = this.redactEncryptedConflictValues(entityInfo, clientDifferences);
        const shownDBDifferences = this.redactEncryptedConflictValues(entityInfo, dbDifferences);
        const shownOverlap = this.redactEncryptedConflictValues(entityInfo, overlap);
        const msg = {
          Message:
            'Inconsistency between old values provided for changed fields, and the values of one or more of those fields in the database. Save operation continued with warning.',
          ClientDifferences: shownClientDifferences,
          DBDifferences: shownDBDifferences,
          Overlap: shownOverlap,
        };
        
        // Log as warning to console and ErrorLog table instead of throwing error
        console.warn('Entity save inconsistency detected but allowing save to continue:', JSON.stringify(msg));
        LogError({
          service: 'ResolverBase',
          operation: 'TestAndSetClientOldValuesToDBValues',
          error: `Entity save inconsistency detected: ${JSON.stringify(msg)}`,
          details: {
            entityName: entityInfo.Name,
            clientDifferences: shownClientDifferences,
            dbDifferences: shownDBDifferences,
            overlap: shownOverlap
          }
        });

        // Create ErrorLog record in the database — use the entity's bound provider so the
        // ErrorLog write goes to the same connection as the entity that triggered it.
        try {
          const md = entityObject.ProviderToUse as unknown as IMetadataProvider;
          const errorLogEntity = await md.GetEntityObject<MJErrorLogEntity>('MJ: Error Logs', contextUser);
          errorLogEntity.Code = 'ENTITY_SAVE_INCONSISTENCY';
          errorLogEntity.Message = `Entity save inconsistency detected for ${entityInfo.Name}: ${JSON.stringify(msg)}`;
          errorLogEntity.Status = 'Warning';
          errorLogEntity.Category = 'Entity Save';
          errorLogEntity.CreatedBy = contextUser.Email || contextUser.Name;
          
          const saveResult = await errorLogEntity.Save();
          if (!saveResult) {
            console.error('Failed to save ErrorLog record');
          }
        } catch (errorLogError) {
          console.error('Error creating ErrorLog record:', errorLogError);
        }
      }
    }

    // If we get here that means we've not thrown an exception, so there is
    // NO OVERLAP, so we can set the new values from the data provided from the client now...
    entityObject.SetMany(clientNewValues);
  }

  /**
   * Loads `entity` by `key` through the read hooks of its entity for `user`. Returns 'refused'
   * when the record exists but the hooks remove it for `user`: the entity is then reset to a new
   * record, so it holds no stored value, and holds a failed result with the not-found message.
   * Returns 'loaded' when the record loads and passes, and 'missing' when there is no record.
   */
  protected async LoadRecordForWrite(
    entity: BaseEntity,
    key: CompositeKey,
    user: UserInfo,
    operation: 'update' | 'delete'
  ): Promise<'loaded' | 'missing' | 'refused'> {
    if (await LoadRecordPassingReadHooks(entity, key, user)) {
      return 'loaded';
    }
    if (!entity.IsSaved) {
      return 'missing';
    }
    entity.NewRecord();
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = operation;
    result.Message = 'Record not found or access denied';
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    entity.RegisterResultHistoryEntry(result);
    return 'refused';
  }

  protected async DeleteRecord(
    entityName: string,
    key: CompositeKey,
    options: DeleteOptionsInput,
    provider: DatabaseProviderBase,
    userPayload: UserPayload,
    pubSub: PubSubEngine
  ) {
    // Check API key scope authorization for entity delete operations
    await this.CheckAPIKeyScopeAuthorization('entity:delete', entityName, userPayload);

    // ...which authorizes "may you delete", never "may you delete without an audit row". Strip
    // the capabilities no client may exercise before they reach the entity.
    options = DeleteOptionsInput.SanitizeFromWire(options, entityName, userPayload?.email);

    if (await this.BeforeDelete(provider, key)) {
      // fire event and proceed if it wasn't cancelled
      const entityObject = await provider.GetEntityObject(entityName, this.GetUserFromPayload(userPayload));
      const loadSuccess = await LoadRecordPassingReadHooks(entityObject, key, this.GetUserFromPayload(userPayload));
      if (!loadSuccess) {
        // Use a generic message to avoid leaking whether a record exists — distinguishing
        // "not found" from "access denied" would let an attacker enumerate valid record IDs.
        throw new GraphQLError(`Record not found or access denied`, {
          extensions: { code: 'LOAD_ENTITY_ERROR', entityName },
        });
      }
      // Grab the values before we delete so we can return the last state if the delete succeeds,
      // projected for the caller.
      const returnValue = ProjectEntityValuesForUser(provider, entityObject.EntityInfo, entityObject.GetAll(), this.GetUserFromPayload(userPayload));

      this.ListenForEntityMessages(entityObject, pubSub, userPayload);
      
      if (await entityObject.Delete(options)) {
        await this.AfterDelete(provider, key); // fire event
        // Cache invalidation is now handled globally by the MJGlobal listener in index.ts
        return returnValue;
      } else {
        // CompleteMessage, for the same reason as the update path above. It matters more going
        // forward: apps already refuse deletes by overriding Delete() and returning false with the
        // reason on LatestResult, and #3971 proposes a first-class delete-validation seam. Every one
        // of those reasons was being replaced by 'Unknown error' at the API boundary.
        throw MarkClientSafeRefusal(new GraphQLError(entityObject.LatestResult?.CompleteMessage ?? 'Unknown error', {
          extensions: RefusalExtensions('DELETE_ENTITY_ERROR', entityName, entityObject.LatestResult),
        }));
      }
    } else {
      throw new GraphQLError('Delete operation canceled by BeforeDelete() handler in ResolverBase', {
        extensions: { code: 'DELETE_ENTITY_ERROR', entityName },
      });
    }
  }

  // Before/After DELETE Event Hooks for Sub-Classes to Override
  protected async BeforeDelete(provider: DatabaseProviderBase, key: CompositeKey): Promise<boolean> {
    return true;
  }
  protected async AfterDelete(provider: DatabaseProviderBase, key: CompositeKey) {}

  // Before/After UPDATE Event Hooks for Sub-Classes to Override
  protected async BeforeUpdate(provider: DatabaseProviderBase, input: any): Promise<boolean> {
    return true;
  }
  protected async AfterUpdate(provider: DatabaseProviderBase, input: any) {}
}
