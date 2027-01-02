import { CurrentTenantWritePolicy, IsTenantWriteScoped } from '../multiTenancy/index.js';
import {
  AggregateExpression,
  AssertClientInputWritableForUser,
  BaseEntity,
  BaseEntityResult,
  BaseEntityEvent,
  CompositeFilterDescriptor,
  CompositeKey,
  DatabaseProviderBase,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  EntityLifecyclePolicyEngine,
  EntityPermissionType,
  EntitySaveOptions,
  FieldSecurityError,
  GetEntitySingleRecordReadChecker,
  HidesEncryptedFieldsFromAPI,
  IMetadataProvider,
  IRunViewProvider,
  IsClientSafeRefusal,
  KeyValuePair,
  LogDebug,
  LogError,
  LogErrorEx,
  LogStatus,
  MarkClientSafeRefusal,
  Metadata,
  NormalizeRunViewParameters,
  ProjectEntityValuesForUser,
  ReadableFieldsTransportKey,
  RecordChangeFieldSecurityProjector,
  RecordChangePayloadFields,
  RecordPassesReadHooks,
  RowsPassingReadHooks,
  LoadRecordPassingReadHooks,
  IsPostRunViewProtectedEntity,
  RunView,
  RunViewParameters,
  RunViewParams,
  RunViewResult,
  ServerOperationScopeManager,
  UserInfo,
  ViewPropertyValues,
  WellKnownUserSource,
} from '@memberjunction/core';
import { ArtifactPermissionEngine, MJAuditLogEntity, MJErrorLogEntity, MJUserViewEntityExtended, ResourcePermissionEngine, UserViewEngine, type MJConversationEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';

/**
 * Extended RunViewResult carrying a non-enumerable reference to the resolved view entity
 * so downstream resolvers (e.g. RunViewResolver) do not re-query `MJ: User Views` a third time.
 */
export type RunViewResultWithResolvedView<T = unknown> = RunViewResult<T> & {
  _resolvedViewEntity?: MJUserViewEntityExtended;
};
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import {
  AreEntityFieldValuesDifferent,
  ClientClauseScreen,
  ClientOldValueToFieldValue,
  DatesEqualAtColumnResolution,
  DetectFieldConcurrencyConflicts,
  FindEntityFieldByCodeNameOrName,
  IsFieldOpaqueToClient,
  JsonStringsEquivalent,
  RedactEncryptedConflictValues,
  UserCache,
  WithoutEchoedOpaqueValues,
  type ConflictDiagnosticEntry,
  type EntityBaseViewAllowList,
} from '@memberjunction/generic-database-provider';
import { PubSubEngine, AuthorizationError } from 'type-graphql';
import { GraphQLError } from 'graphql';
import { RefusalExtensions } from './refusalExtensions.js';
import { EntityReadPermissionError } from './EntityReadPermissionError.js';
import { AssertAPIKeyScopeForRequest } from '../auth/APIKeyRequestScope.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import {
  GetImpersonationSession,
  IMPERSONATION_FORBIDDEN_ENTITY_NAMES,
  IsConversationAllowedDuringImpersonation,
  IsConversationDetailChildEntity,
  IsConversationDirectChildEntity,
  IsEntityForbiddenDuringImpersonation,
} from '../auth/impersonationGuard.js';
import sql from 'mssql';
import { httpTransport, CloudEvent, emitterFor } from 'cloudevents';

import { RunViewGenericParams, UserPayload } from '../types.js';
import { RunDynamicViewInput, RunViewByIDInput, RunViewByNameInput } from './RunViewResolver.js';
import { DeleteOptionsInput } from './DeleteOptionsInput.js';
import { MJEvent, MJEventType, MJGlobal, UUIDsEqual, ENCRYPTED_SENTINEL, ReplaceByteArraysWithBase64, EscapeSQLString, IsValueEncrypted, IsOnlyTimezoneShift, Canonicalize } from '@memberjunction/global';
import { SQLParser, IsBalancedSQLFragment, LexSQL, StrictFragmentValidator, type StrictStatementReads } from '@memberjunction/sql-parser';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { EncryptionEngine, IsEncryptionKeyUnavailable, ReportEncryptionKeyUnavailable } from '@memberjunction/encryption';
import { PUSH_STATUS_UPDATES_TOPIC, PublishStatusUpdate, StatusUpdateOwnerID } from './PushStatusResolver.js';
import { CACHE_INVALIDATION_TOPIC, MayBroadcastRecordData } from './CacheInvalidationResolver.js';
import { PubSubManager } from './PubSubManager.js';
import { CanMemoizeMappedView, MappedViewBody, PrepareMappedWireView } from './columnarWireFormat.js';
import { ClientSafeViewFailure, ClientSafeViewResult } from './viewQueryFailure.js';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { Subscription } from 'rxjs';

const SharedFieldMapper = new FieldMapper();

/**
 * Entities whose update is always hydrated from the stored row, never from the client's `OldValues___`, though they
 * do not track record changes: their server-side write rules compare against the prior state, which a client could
 * otherwise supply itself (lower-case names). See `ResolverBase.MustLoadTruthFromDatabase`.
 *
 * `mj: conversations` and `mj: ai agent sessions` carry the anonymous realtime-session ownership key
 * (`ExternalID` / `ConversationID`), which their server entities refuse an anonymous visitor to change — a rule
 * that decides on `Dirty`, so the baseline must be the stored row, not a client-supplied one (#4931).
 *
 * `mj: projects` (conversation folders) is refused a change to `OwnerUserID` or `ParentID` by anyone but the
 * stored owner, a rule that reads the stored owner, so it must hold even if a host stops tracking its changes.
 *
 * `mj: diagnostic sender registrations` is refused a change to its guarded fields by a rule that decides on
 * `Dirty`, so the baseline must be the stored row.
 *
 * `mj: graph edges` and `mj: graph concepts` gate approval/deprecation on the stored `Status` and on `Dirty`
 * governed columns (and `Attributes` review stamp on edges) in `MJGraphEdgeEntityServer` /
 * `MJGraphConceptEntityServer`, so the baseline must always come from the stored row even if a host stops
 * tracking changes.
 *
 * `mj: actions` gates code approval on `Dirty` (`Code`, `UserPrompt`, `Type`, `RuntimeActionConfiguration`)
 * and stored `CodeApprovalStatus` in `MJActionEntityServer`, so the baseline must always come from the
 * stored row rather than client-supplied prior values.
 *
 * `mj: ai agent notes` gates canonical authority and material-field approval invalidation on `Dirty`
 * and stored `IsCanonical`/`Status`/material columns in `MJAIAgentNoteEntityServer` (Finding 60), so
 * the baseline must always come from the stored row even when `TrackRecordChanges` is off.
 *
 * `mj: comments` and `mj: field suggestions` gate anchor/comment-type constraints, post-create field
 * immutability, server-only lifecycle columns, and `Outcome` state transitions on `Dirty` and stored
 * `OldValue` in `MJCommentEntityServer` and `MJFieldSuggestionEntityServer`, so the baseline must
 * always come from the stored row rather than client-supplied `OldValues___`.
 *
 * `mj: resource permissions` is refused a change to its grant fields (status, level, grantee, resource, grantor,
 * time window) without grant rights, a rule that decides on `Dirty` and reads the stored grantee and grantor, so
 * the baseline must be the stored row.
 *
 * `mj: user routines` is refused a save by anyone but an Owner-type user unless both the stored and the new
 * `UserID` are the caller, a rule that reads the stored owner, so the baseline must be the stored row.
 *
 * `mj: entities` and `mj: entity fields`: their server entities restrict who may change
 * `Configuration.AdditionalSchemaInfo` and `Configuration.DeclaredColumn` by comparing with the stored
 * value, so the baseline must be the stored row.
 *
 * `mj: files`: its server entity guards the storage location fields of an existing row with a rule that decides on
 * `Dirty`, so the baseline must be the stored row.
 */
const ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW: ReadonlySet<string> = new Set([
  'mj: record changes',
  'mj: entities',
  'mj: entity fields',
  'mj: conversation details',
  'mj: data context items',
  'mj: conversations',
  'mj: comments',
  'mj: field suggestions',
  'mj: ai agent sessions',
  'mj: ai agent runs',
  'mj: ai agent notes',
  'mj: projects',
  'mj: diagnostic sender registrations',
  'mj: graph edges',
  'mj: graph concepts',
  'mj: actions',
  'mj: artifacts',
  'mj: artifact versions',
  'mj: artifact permissions',
  'mj: artifact version attributes',
  'mj: collections',
  'mj: collection permissions',
  'mj: dashboard permissions',
  'mj: collection artifacts',
  'mj: artifact working states',
  'mj: artifact guest share links',
  'mj: api keys',
  'mj: communication endpoints',
  'mj: communication logs',
  'mj: communication endpoint principals',
  'mj: metadata overrides',
  'mj: resource permissions',
  'mj: user routines',
  'mj: files',
  'mj: scheduled jobs',
  'mj: magic link invites',
]);

interface ActiveEntitySessionListener {
  pubSub: PubSubEngine;
  userPayload: UserPayload;
  lastSeenAt: number;
}

export const ACTIVE_ENTITY_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ACTIVE_ENTITY_SESSION_MAX_PER_ENTITY = 2048;

interface SharedEntityListenerEntry {
  Resolver: ResolverBase;
  Sessions: Map<string, ActiveEntitySessionListener>;
}

export class ResolverBase {
  private static _emit = process.env.CLOUDEVENTS_HTTP_TRANSPORT ? emitterFor(httpTransport(process.env.CLOUDEVENTS_HTTP_TRANSPORT)) : null;
  private static _cloudeventsHeaders = process.env.CLOUDEVENTS_HTTP_HEADERS ? JSON.parse(process.env.CLOUDEVENTS_HTTP_HEADERS) : {};

  private static readonly _sharedEntityListenersKey = '___MJServer___ResolverBase___SharedEntityListeners';
  private static readonly _sharedSubscriptionKey = '___MJServer___ResolverBase___SharedEventSubscription';

  private static getSharedEntityListeners(): Map<string, SharedEntityListenerEntry> {
    const g = MJGlobal.Instance.GetGlobalObjectStore();
    if (!g[ResolverBase._sharedEntityListenersKey]) {
      g[ResolverBase._sharedEntityListenersKey] = new Map<string, SharedEntityListenerEntry>();
    }
    return g[ResolverBase._sharedEntityListenersKey] as Map<string, SharedEntityListenerEntry>;
  }

  private static getSharedSubscription(): Subscription | null {
    const g = MJGlobal.Instance.GetGlobalObjectStore();
    return (g[ResolverBase._sharedSubscriptionKey] as Subscription | undefined) ?? null;
  }

  private static setSharedSubscription(sub: Subscription | null): void {
    const g = MJGlobal.Instance.GetGlobalObjectStore();
    g[ResolverBase._sharedSubscriptionKey] = sub;
  }

  /**
   * Resets process-shared entity message listeners and unsubscribes the shared MJGlobal listener.
   * Exposed for tests to guarantee clean isolation.
   */
  public static ResetEntityMessageListenersForTests(): void {
    const sub = ResolverBase.getSharedSubscription();
    if (sub) {
      sub.unsubscribe();
      ResolverBase.setSharedSubscription(null);
    }
    const sharedMap = ResolverBase.getSharedEntityListeners();
    sharedMap.clear();
  }

  /**
   * Number of distinct entities currently registered for message listening.
   */
  public static get ActiveEntityListenerCount(): number {
    return ResolverBase.getSharedEntityListeners().size;
  }

  /**
   * Whether the single shared MJGlobal subscription is currently active.
   */
  public static get HasActiveSharedSubscription(): boolean {
    return ResolverBase.getSharedSubscription() !== null;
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
  /**
   * Precomputed per-entity / per-request field-mapping plan shared across rows in
   * {@link MapFieldNamesToCodeNames} and {@link ArrayMapFieldNamesToCodeNames}.
   */
  private buildFieldMappingPlan(
    entityName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    deniedReadFields?: Set<string>,
    recordChangeProjector?: RecordChangeFieldSecurityProjector
  ): {
    entityInfo: EntityInfo;
    fieldsToProcess: Array<{ name: string; mappedFieldName: string; isDenied: boolean }>;
    readableFields: string[] | null;
    projector: RecordChangeFieldSecurityProjector | undefined;
    encryptedFields: EntityFieldInfo[];
    checkBinary: boolean;
  } {
    const md = provider ?? new Metadata();
    const entityInfo = md.EntityByName(entityName);
    if (!entityInfo) throw new Error(`Entity ${entityName} not found in metadata`);

    const denied = deniedReadFields ?? (
      entityInfo.EffectiveReadFieldSecurityApplies && contextUser
        ? entityInfo.GetEffectiveDeniedReadFields(contextUser)
        : null
    );

    const fieldsToProcess: Array<{ name: string; mappedFieldName: string; isDenied: boolean }> = [];
    for (const f of entityInfo.Fields) {
      const mappedFieldName = SharedFieldMapper.MapFieldName(f.CodeName);
      const isDenied = Boolean(denied?.has(f.Name.trim().toLowerCase()));
      if (isDenied || mappedFieldName !== f.Name) {
        fieldsToProcess.push({ name: f.Name, mappedFieldName, isDenied });
      }
    }

    const readableFields = this.BuildReadableFieldsTransportValue(entityInfo, denied);
    const projector = contextUser && RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo)
      ? (recordChangeProjector ?? new RecordChangeFieldSecurityProjector(md, contextUser))
      : undefined;
    const encryptedFields = entityInfo.EncryptedFields ?? [];
    const checkBinary = entityInfo.HasBinaryFields !== false;

    return {
      entityInfo,
      fieldsToProcess,
      readableFields,
      projector,
      encryptedFields,
      checkBinary,
    };
  }

  /**
   * Applies synchronous field renaming, FLS stripping, readable-fields transport stamping, and
   * Record Changes payload projection for a single row using a precomputed mapping plan.
   */
  private mapRowSynchronously(
    dataObject: Record<string, unknown> | null | undefined,
    plan: ReturnType<ResolverBase['buildFieldMappingPlan']>
  ): Record<string, unknown> | null {
    if (!dataObject || Object.keys(dataObject).length === 0) {
      return null;
    }
    let row: Record<string, unknown> = plan.checkBinary
      ? ReplaceByteArraysWithBase64({ ...dataObject })
      : { ...dataObject };

    for (let i = 0; i < plan.fieldsToProcess.length; i++) {
      const fp = plan.fieldsToProcess[i];
      if (Object.prototype.hasOwnProperty.call(row, fp.name)) {
        if (fp.isDenied) {
          delete row[fp.name];
          delete row[fp.mappedFieldName];
        } else {
          row[fp.mappedFieldName] = row[fp.name];
          delete row[fp.name];
        }
      }
    }

    if (plan.readableFields) {
      row[ReadableFieldsTransportKey] = plan.readableFields;
    }

    if (plan.projector) {
      row = plan.projector.ProjectRow(row);
    }

    return row;
  }

  /**
   * Decrypts or masks encrypted fields on a mapped row when `plan.encryptedFields.length > 0`.
   * A value not in the encrypted format gets the same rule as {@link FilterEncryptedFieldsForAPI}.
   */
  private async decryptRowEncryptedFields(
    row: Record<string, unknown>,
    encryptedFields: EntityFieldInfo[],
    contextUser?: UserInfo
  ): Promise<void> {
    for (const field of encryptedFields) {
      const fieldName = field.CodeName;
      const value = row[fieldName];

      if (value === null || value === undefined) continue;

      const engine = EncryptionEngine.Instance;
      await engine.Config(false, contextUser);
      const keyMarker = field.EncryptionKeyID ? engine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
      if (typeof value === 'string' && IsValueEncrypted(value, keyMarker)) {
        if (field.AllowDecryptInAPI) {
          if (contextUser) {
            try {
              const decryptedValue = await engine.Decrypt(value, contextUser);
              row[fieldName] = decryptedValue;
            } catch (err) {
              if (IsEncryptionKeyUnavailable(err)) {
                ReportEncryptionKeyUnavailable(err);
              } else {
                LogError(`Failed to decrypt field ${fieldName} for API response: ${err}`);
              }
              row[fieldName] = ENCRYPTED_SENTINEL;
            }
          } else {
            row[fieldName] = ENCRYPTED_SENTINEL;
          }
        } else if (!field.SendEncryptedValue) {
          row[fieldName] = ENCRYPTED_SENTINEL;
        }
      } else {
        row[fieldName] = await this.apiValueForClearEncryptedField(field, value, fieldName, contextUser);
      }
    }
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

  private async canMapEntityRecordForUser(
    entityName: string,
    dataObject: {
      ID?: string | null;
      ArtifactID?: string | null;
      CollectionID?: string | null;
      ArtifactVersionID?: string | null;
      ConversationID?: string | null;
      ConversationDetailID?: string | null;
      AnchorType?: MJConversationEntity['AnchorType'] | null;
      UserID?: string | null;
      ParentID?: string | null;
      ProjectID?: string | null;
      AdditionalData?: string | null;
      LinkedEntityID?: string | null;
      LinkedRecordID?: string | null;
      AnchorKey?: string | null;
      AnchorMetadata?: string | null;
      TypeID?: string | null;
      ExternalID?: string | null;
    },
    contextUser?: UserInfo,
    provider?: IMetadataProvider
  ): Promise<boolean> {
    const impersonationSession = GetImpersonationSession(contextUser);
    if (impersonationSession) {
      const entityMeta = (provider ?? contextUser?.OwningProvider)?.EntityByName?.(entityName);
      if (IsEntityForbiddenDuringImpersonation(entityName, contextUser, entityMeta)) {
        return false;
      }
      if (entityName === 'MJ: Conversations') {
        if (
          !IsConversationAllowedDuringImpersonation(
            { UserID: dataObject.UserID, AnchorType: dataObject.AnchorType },
            impersonationSession.targetUserId
          )
        ) {
          return false;
        }
      } else if (
        IsConversationDirectChildEntity(entityName) ||
        IsConversationDetailChildEntity(entityName)
      ) {
        const aclProvider = provider ?? contextUser?.OwningProvider ?? Metadata.Provider;
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!aclProvider || !systemUser) {
          return false;
        }
        const rv = RunView.FromMetadataProvider(aclProvider);
        let convId = '';
        if (IsConversationDirectChildEntity(entityName)) {
          convId = typeof dataObject.ConversationID === 'string' ? dataObject.ConversationID.trim() : '';
        } else {
          const detailId = typeof dataObject.ConversationDetailID === 'string' ? dataObject.ConversationDetailID.trim() : '';
          if (!IsValidUUID(detailId)) {
            return false;
          }
          const detailRes = await rv.RunView<{ ID: string; ConversationID?: string | null }>(
            {
              EntityName: 'MJ: Conversation Details',
              ExtraFilter: `ID='${EscapeSQLString(detailId)}'`,
              Fields: ['ID', 'ConversationID'],
              SkipTotalRowCount: true,
              ResultType: 'simple',
            },
            systemUser
          );
          const parentDetail = detailRes.Success ? detailRes.Results?.[0] : undefined;
          convId = typeof parentDetail?.ConversationID === 'string' ? parentDetail.ConversationID.trim() : '';
        }
        if (!IsValidUUID(convId)) {
          return false;
        }
        const convRes = await rv.RunView<{ ID: string; UserID?: string | null; AnchorType?: string | null }>(
          {
            EntityName: 'MJ: Conversations',
            ExtraFilter: `ID='${EscapeSQLString(convId)}'`,
            Fields: ['ID', 'UserID', 'AnchorType'],
            SkipTotalRowCount: true,
            ResultType: 'simple',
          },
          systemUser
        );
        const parentConv = convRes.Success ? convRes.Results?.[0] : undefined;
        if (
          !IsConversationAllowedDuringImpersonation(parentConv, impersonationSession.targetUserId)
        ) {
          return false;
        }
      }
    }

    if (
      entityName === 'MJ: Artifact Working States' ||
      entityName === 'MJ: Artifact Guest Share Links' ||
      entityName === 'MJ: User Connected Account Tokens'
    ) {
      return false;
    }

    const resolvedProviderForCheck = provider ?? contextUser?.OwningProvider ?? Metadata.Provider ?? null;
    let singleRecordChecker = GetEntitySingleRecordReadChecker(entityName);
    if (!singleRecordChecker && resolvedProviderForCheck) {
      let parentCursor = resolvedProviderForCheck.EntityByName?.(entityName)?.ParentEntityInfo ?? null;
      while (parentCursor && !singleRecordChecker) {
        singleRecordChecker = GetEntitySingleRecordReadChecker(parentCursor.Name);
        parentCursor = parentCursor.ParentEntityInfo;
      }
    }
    if (singleRecordChecker) {
      const sysId = UserCache.Instance.GetSystemUser()?.ID;
      const isSystem = Boolean(
        contextUser &&
          ((sysId && UUIDsEqual(contextUser.ID, sysId)) ||
            WellKnownUserSource.Instance.IsSystemUser(contextUser))
      );
      if (isSystem) {
        return true;
      }
      if (!contextUser || !resolvedProviderForCheck) {
        return false;
      }
      try {
        return await singleRecordChecker(
          resolvedProviderForCheck,
          contextUser,
          entityName,
          dataObject as Record<string, unknown>
        );
      } catch (err) {
        LogError(
          `ResolverBase.canMapEntityRecordForUser failed single-record ACL check on ${entityName}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        return false;
      }
    }

    const gatedEntities = new Set<string>([
      'MJ: Artifacts',
      'MJ: Artifact Versions',
      'MJ: Artifact Version Attributes',
      'MJ: Artifact Permissions',
      'MJ: Collections',
      'MJ: Collection Permissions',
      'MJ: Collection Artifacts',
    ]);
    if (!gatedEntities.has(entityName)) {
      return true;
    }

    const sysId = UserCache.Instance.GetSystemUser()?.ID;
    const isSystem = Boolean(
      contextUser &&
        ((sysId && UUIDsEqual(contextUser.ID, sysId)) ||
          WellKnownUserSource.Instance.IsSystemUser(contextUser))
    );
    if (isSystem) {
      return true;
    }

    if (!contextUser) {
      return false;
    }

    const aclProvider = provider ?? contextUser.OwningProvider ?? Metadata.Provider;
    if (!aclProvider) {
      return false;
    }

    try {
      if (entityName === 'MJ: Artifacts') {
        const artifactId = typeof dataObject.ID === 'string' ? dataObject.ID.trim() : '';
        if (!IsValidUUID(artifactId)) {
          return false;
        }
        return await ArtifactPermissionEngine.Instance.CheckPermission(
          aclProvider,
          artifactId,
          contextUser,
          'Read'
        );
      }

      if (entityName === 'MJ: Artifact Versions' || entityName === 'MJ: Artifact Permissions') {
        const artifactId = typeof dataObject.ArtifactID === 'string' ? dataObject.ArtifactID.trim() : '';
        if (!IsValidUUID(artifactId)) {
          return false;
        }
        return await ArtifactPermissionEngine.Instance.CheckPermission(
          aclProvider,
          artifactId,
          contextUser,
          'Read'
        );
      }

      if (entityName === 'MJ: Collections') {
        const collectionId = typeof dataObject.ID === 'string' ? dataObject.ID.trim() : '';
        if (!IsValidUUID(collectionId)) {
          return false;
        }
        const perms = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissions(
          aclProvider,
          collectionId,
          contextUser
        );
        return perms.CanRead;
      }

      if (entityName === 'MJ: Collection Permissions') {
        const collectionId = typeof dataObject.CollectionID === 'string' ? dataObject.CollectionID.trim() : '';
        if (!IsValidUUID(collectionId)) {
          return false;
        }
        const perms = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissions(
          aclProvider,
          collectionId,
          contextUser
        );
        return perms.CanRead;
      }

      if (entityName === 'MJ: Artifact Version Attributes') {
        const versionId = typeof dataObject.ArtifactVersionID === 'string' ? dataObject.ArtifactVersionID.trim() : '';
        if (!IsValidUUID(versionId)) {
          return false;
        }
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
          return false;
        }
        const rv = RunView.FromMetadataProvider(aclProvider);
        const verParams: RunViewParams = {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ID='${EscapeSQLString(versionId)}'`,
          Fields: ['ID', 'ArtifactID'],
          SkipTotalRowCount: true,
          ResultType: 'simple',
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(verParams);
        const verRes = await rv.RunView<{ ID: string; ArtifactID: string }>(verParams, systemUser);
        const artifactId =
          verRes.Success && verRes.Results && verRes.Results.length > 0
            ? verRes.Results[0].ArtifactID?.trim()
            : '';
        if (!artifactId || !IsValidUUID(artifactId)) {
          return false;
        }
        return await ArtifactPermissionEngine.Instance.CheckPermission(
          aclProvider,
          artifactId,
          contextUser,
          'Read'
        );
      }

      if (entityName === 'MJ: Collection Artifacts') {
        const collectionId = typeof dataObject.CollectionID === 'string' ? dataObject.CollectionID.trim() : '';
        const versionId = typeof dataObject.ArtifactVersionID === 'string' ? dataObject.ArtifactVersionID.trim() : '';
        if (!IsValidUUID(collectionId) || !IsValidUUID(versionId)) {
          return false;
        }
        const colPerms = await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissions(
          aclProvider,
          collectionId,
          contextUser
        );
        if (!colPerms.CanRead) {
          return false;
        }
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
          return false;
        }
        const rv = RunView.FromMetadataProvider(aclProvider);
        const verParams: RunViewParams = {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ID='${EscapeSQLString(versionId)}'`,
          Fields: ['ID', 'ArtifactID'],
          SkipTotalRowCount: true,
          ResultType: 'simple',
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(verParams);
        const verRes = await rv.RunView<{ ID: string; ArtifactID: string }>(verParams, systemUser);
        const artifactId =
          verRes.Success && verRes.Results && verRes.Results.length > 0
            ? verRes.Results[0].ArtifactID?.trim()
            : '';
        if (!artifactId || !IsValidUUID(artifactId)) {
          return false;
        }
        return await ArtifactPermissionEngine.Instance.CheckPermission(
          aclProvider,
          artifactId,
          contextUser,
          'Read'
        );
      }

      return false;
    } catch (err) {
      LogError(
        `ResolverBase.canMapEntityRecordForUser failed ACL check on ${entityName}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  protected async MapFieldNamesToCodeNames(
    entityName: string,
    dataObject: any,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    deniedReadFields?: Set<string>,
    recordChangeProjector?: RecordChangeFieldSecurityProjector
  ): Promise<any> {
    if (!dataObject || Object.keys(dataObject).length === 0) {
      return null;
    }
    if (!(await this.canMapEntityRecordForUser(entityName, dataObject, contextUser, provider))) {
      return null;
    }
    if (!(await RecordPassesReadHooks(entityName, dataObject as Record<string, unknown>, contextUser, provider))) {
      return null;
    }
    const plan = this.buildFieldMappingPlan(entityName, contextUser, provider, deniedReadFields, recordChangeProjector);
    const mapped = this.mapRowSynchronously(dataObject as Record<string, unknown>, plan);
    if (mapped && plan.encryptedFields.length > 0) {
      await this.decryptRowEncryptedFields(mapped, plan.encryptedFields, contextUser);
    }
    return mapped;
  }

  /**
   * Reverse-maps GraphQL-safe field names back to entity CodeNames in a mutation input object.
   * For example, `_mj__integration_SyncStatus` is mapped back to `__mj_integration_SyncStatus`.
   * Also reverse-maps keys inside the `OldValues___` array if present.
   * This is the inverse of MapFieldNamesToCodeNames and must be called before passing
   * GraphQL input to entity SetMany() or field lookups.
   */
  protected ReverseMapInputFieldNames(input: Record<string, unknown>): Record<string, unknown> {
    const mapped: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (key === 'OldValues___') {
        // Reverse-map the Key property inside each OldValues entry
        const oldValues = input[key] as Array<{ Key: string; Value: unknown }>;
        mapped[key] = oldValues.map((item) => ({
          Key: SharedFieldMapper.ReverseMapFieldName(item.Key),
          Value: item.Value,
        }));
      } else if (key === 'RestoreContext___') {
        // Pass through the restore-context blob unchanged — its inner field
        // names (SourceChangeID, Reason) are not entity-field names.
        mapped[key] = input[key];
      } else {
        mapped[SharedFieldMapper.ReverseMapFieldName(key)] = input[key];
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
    if (
      entityName === 'MJ: Artifact Working States' ||
      entityName === 'MJ: User Connected Account Tokens'
    ) {
      return [];
    }
    if (GetImpersonationSession(contextUser)) {
      const entityMeta = (provider ?? contextUser?.OwningProvider)?.EntityByName?.(entityName);
      if (IsEntityForbiddenDuringImpersonation(entityName, contextUser, entityMeta)) {
        return [];
      }
      if (
        entityName === 'MJ: Conversations' ||
        IsConversationDirectChildEntity(entityName) ||
        IsConversationDetailChildEntity(entityName)
      ) {
        const permittedRows: typeof dataObjectArray = [];
        for (let i = 0; i < dataObjectArray.length; i++) {
          if (await this.canMapEntityRecordForUser(entityName, dataObjectArray[i], contextUser, provider)) {
            permittedRows.push(dataObjectArray[i]);
          }
        }
        if (permittedRows.length === 0) {
          return [];
        }
        dataObjectArray = permittedRows;
      }
    }
    const isGuestShareLinks = entityName === 'MJ: Artifact Guest Share Links';
    let isSystem = false;
    let sourceRows = dataObjectArray;
    if (isGuestShareLinks) {
      const sysId = UserCache?.Instance?.GetSystemUser()?.ID;
      isSystem = Boolean(
        contextUser &&
          ((sysId && UUIDsEqual(contextUser.ID, sysId)) ||
            WellKnownUserSource?.Instance?.IsSystemUser(contextUser))
      );
      if (!isSystem) {
        if (!contextUser) {
          return [];
        }
        const aclProvider = provider ?? contextUser.OwningProvider ?? Metadata.Provider;
        if (!aclProvider) {
          return [];
        }
        const uniqueArtifactIds: string[] = [];
        const seenArtifactIds = new Set<string>();
        for (let i = 0; i < dataObjectArray.length; i++) {
          const candidate = dataObjectArray[i] as { ArtifactID?: string | null };
          const artifactId = typeof candidate?.ArtifactID === 'string' ? candidate.ArtifactID.trim() : '';
          if (IsValidUUID(artifactId)) {
            const key = artifactId.toLowerCase();
            if (!seenArtifactIds.has(key)) {
              seenArtifactIds.add(key);
              uniqueArtifactIds.push(artifactId);
            }
          }
        }
        const permByArtifactLower = new Map<string, boolean>();
        if (uniqueArtifactIds.length > 0) {
          try {
            const batchPerms = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
              aclProvider,
              uniqueArtifactIds,
              contextUser
            );
            for (const artifactId of uniqueArtifactIds) {
              const perms = batchPerms.get(artifactId);
              permByArtifactLower.set(artifactId.toLowerCase(), Boolean(perms?.CanShare || perms?.CanDelete));
            }
          } catch {
            // Fail closed on batch error
          }
        }
        const permitted: typeof dataObjectArray = [];
        for (let i = 0; i < dataObjectArray.length; i++) {
          const candidate = dataObjectArray[i] as { ArtifactID?: string | null };
          const artifactId = typeof candidate?.ArtifactID === 'string' ? candidate.ArtifactID.trim() : '';
          if (IsValidUUID(artifactId) && permByArtifactLower.get(artifactId.toLowerCase()) === true) {
            permitted.push(dataObjectArray[i]);
          }
        }
        if (permitted.length === 0) {
          return [];
        }
        sourceRows = permitted;
      }
    }
    sourceRows = await RowsPassingReadHooks(entityName, sourceRows as Record<string, unknown>[], contextUser, provider);
    if (sourceRows.length === 0) {
      return [];
    }
    // Precompute the entity lookup, FieldMapper plan, denied-fields set, readable-fields list,
    // and Record Changes projector ONCE for the whole array rather than per row.
    const plan = this.buildFieldMappingPlan(entityName, contextUser, provider);
    const hasEncryptedFields = plan.encryptedFields.length > 0;
    const mapped: Array<Record<string, unknown> | null> = new Array(sourceRows.length);
    for (let i = 0; i < sourceRows.length; i++) {
      const row = this.mapRowSynchronously(sourceRows[i] as Record<string, unknown>, plan);
      if (row && hasEncryptedFields) {
        await this.decryptRowEncryptedFields(row, plan.encryptedFields, contextUser);
      }
      if (row && isGuestShareLinks && !isSystem) {
        if (Object.prototype.hasOwnProperty.call(row, 'TokenHash')) {
          row['TokenHash'] = '';
        }
        if (Object.prototype.hasOwnProperty.call(row, 'tokenHash')) {
          row['tokenHash'] = '';
        }
      }
      mapped[i] = row;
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
    // fls-guard: MapFieldNamesToCodeNames drops the fields the caller may not read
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
      if (!field.SendEncryptedValue) {
        // SendEncryptedValue is false - replace with sentinel immediately without touching EncryptionEngine
        dataObject[fieldName] = ENCRYPTED_SENTINEL;
        continue;
      }

      const engine = EncryptionEngine.Instance;
      await engine.Config(false, contextUser);
      const keyMarker = field.EncryptionKeyID ? engine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
      // Ciphertext passes as it is (PreserveRestrictedApiCiphertext keeps DB/cache ciphertext intact)
      if (typeof value !== 'string' || !IsValueEncrypted(value, keyMarker)) {
        dataObject[fieldName] = await this.apiValueForClearEncryptedField(field, value, fieldName, contextUser);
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

  /**
   * The 5 baseline seeded system relationship views permitted by `UI: Own or Shared User Views`.
   */
  private static readonly SEEDED_SYSTEM_USER_VIEW_IDS = new UUIDSet([
    '20B0CCEC-6A37-EF11-86D4-000D3A4E707E',
    '3CB0CCEC-6A37-EF11-86D4-000D3A4E707E',
    '56B0CCEC-6A37-EF11-86D4-000D3A4E707E',
    '78B0CCEC-6A37-EF11-86D4-000D3A4E707E',
    '9CB0CCEC-6A37-EF11-86D4-000D3A4E707E',
  ]);

  /**
   * Returns true when `contextUser` is a scope-limited principal (anonymous/scoped magic link,
   * widget guest, row-filtered/acting-context API key, or PublicAnonymous) that must NEVER inherit
   * global `IsShared` or baseline seeded system views.
   */
  private isScopeLimitedSavedViewPrincipal(contextUser: UserInfo): boolean {
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
      return false;
    }
    return (
      IsScopeLimitedPrincipal(contextUser) ||
      Boolean(contextUser.WidgetGuestContext) ||
      Boolean(contextUser.APIKeyRowFilters && contextUser.APIKeyRowFilters.length > 0) ||
      Boolean(contextUser.APIKeyActingContext) ||
      contextUser.AuthMethod === 'PublicAnonymous'
    );
  }

  /**
   * Evaluates per-caller authorization to read/run a saved `MJ: User Views` record (M10).
   * Never mutates the shared cached entity instance (`UserViewEngine` loads as System user).
   * Allows: System user, sysadmin Owner/System role, view owner (`UserID`), baseline seeded system
   * views, shared views (`IsShared === true`), or an explicit `CanUserView` / `ResourcePermissionEngine`
   * grant to `contextUser`. Scope-limited principals are NEVER granted access via `IsShared` or
   * baseline seeded system views (and anonymous guests cannot access saved views). Fails closed
   * when `contextUser` is missing or none of the above holds.
   */
  protected IsUserAuthorizedToViewSavedView(
    view: MJUserViewEntityExtended | null | undefined,
    contextUser?: UserInfo,
    isSystemUser = false,
  ): boolean {
    if (!view) {
      return false;
    }
    if (isSystemUser || (contextUser && WellKnownUserSource.Instance.IsSystemUser(contextUser))) {
      return true;
    }
    if (!contextUser?.ID) {
      return false;
    }
    if (this.isScopeLimitedSavedViewPrincipal(contextUser)) {
      // Anonymous / guest sessions share a generic principal ID and must not execute saved views.
      if (
        contextUser.IsMagicLinkAnonymous ||
        Boolean(contextUser.WidgetGuestContext) ||
        contextUser.AuthMethod === 'PublicAnonymous'
      ) {
        return false;
      }
      // Non-anonymous scope-limited sessions (e.g. MagicLinkScope, row-filtered API key):
      // reject IsShared and seeded system views; require explicit ownership or direct ResourcePermission grant.
      if (view.UserID && UUIDsEqual(view.UserID, contextUser.ID)) {
        return true;
      }
      return this.getUserViewResourcePermissionLevel(view, contextUser) !== null;
    }
    if (
      contextUser.Type?.trim().toLowerCase() === 'owner' ||
      contextUser.UserRoles?.some((r) => r.Role?.trim().toLowerCase() === 'system')
    ) {
      return true;
    }
    if (view.UserID && UUIDsEqual(view.UserID, contextUser.ID)) {
      return true;
    }
    if (view.ID && ResolverBase.SEEDED_SYSTEM_USER_VIEW_IDS.Has(view.ID)) {
      return true;
    }
    if (view.IsShared === true) {
      return true;
    }
    if (typeof view.CanUserView === 'function') {
      try {
        if (view.CanUserView(contextUser)) {
          return true;
        }
      } catch {
        // Fall through to ResourcePermissionEngine lookup if entity metadata isn't hydrated
      }
    }
    return this.getUserViewResourcePermissionLevel(view, contextUser) !== null;
  }

  /**
   * Evaluates per-caller authorization to persist run results (`SaveViewResults: true`) against a
   * saved `MJ: User Views` record (M10). Requires view ownership, System/Owner role, or `Edit`/`Owner`
   * resource permission — preventing read-only viewers from mutating another user's view run history.
   */
  protected IsUserAuthorizedToSaveViewResults(
    view: MJUserViewEntityExtended | null | undefined,
    contextUser?: UserInfo,
    isSystemUser = false,
  ): boolean {
    if (!view) {
      return false;
    }
    if (isSystemUser || (contextUser && WellKnownUserSource.Instance.IsSystemUser(contextUser))) {
      return true;
    }
    if (!contextUser?.ID) {
      return false;
    }
    if (view.UserID && UUIDsEqual(view.UserID, contextUser.ID)) {
      return true;
    }
    if (
      contextUser.Type?.trim().toLowerCase() === 'owner' ||
      contextUser.UserRoles?.some((r) => r.Role?.trim().toLowerCase() === 'system')
    ) {
      return true;
    }
    const permLevel = this.getUserViewResourcePermissionLevel(view, contextUser);
    return permLevel === 'Edit' || permLevel === 'Owner';
  }

  private getUserViewResourcePermissionLevel(
    view: MJUserViewEntityExtended,
    contextUser: UserInfo,
  ): 'View' | 'Edit' | 'Owner' | null {
    if (!view.ID) {
      return null;
    }
    try {
      const resourceTypes = ResourcePermissionEngine.Instance.ResourceTypes;
      const userViewsType = Array.isArray(resourceTypes)
        ? resourceTypes.find((rt) => rt.Entity === 'MJ: User Views')
        : undefined;
      if (!userViewsType) {
        return null;
      }
      return ResourcePermissionEngine.Instance.GetUserResourcePermissionLevel(
        userViewsType.ID,
        view.ID,
        contextUser,
      );
    } catch {
      return null;
    }
  }

  /**
   * Picks the best authorized view from candidate views matching a name:
   * caller's own view first, then shared/granted views. Never returns another user's private view.
   */
  private selectAuthorizedViewByName(
    candidates: readonly MJUserViewEntityExtended[],
    contextUser?: UserInfo,
    isSystemUser = false,
  ): MJUserViewEntityExtended | null {
    const authorized = candidates.filter((v) =>
      this.IsUserAuthorizedToViewSavedView(v, contextUser, isSystemUser)
    );
    if (authorized.length === 0) {
      return null;
    }
    if (contextUser?.ID) {
      const owned = authorized.find((v) => v.UserID && UUIDsEqual(v.UserID, contextUser.ID));
      if (owned) {
        return owned;
      }
    }
    return authorized[0];
  }

  /**
   * Resolves a User View by name, consulting the in-memory {@link UserViewEngine} cache first
   * and falling back to a database `RunView` only on a cache miss. Enforces per-caller view
   * authorization (M10), preferring the caller's own view before shared/granted views and never
   * returning another user's private view.
   */
  protected async resolveUserViewByName(
    viewName: string,
    provider: DatabaseProviderBase,
    contextUser?: UserInfo,
    isSystemUser = false,
  ): Promise<MJUserViewEntityExtended | null> {
    if (UserViewEngine.Instance.Loaded) {
      const normalizedTarget = viewName.trim().toLowerCase();
      let allViews: MJUserViewEntityExtended[] = [];
      try {
        const candidateList = UserViewEngine.Instance.AllViews;
        if (Array.isArray(candidateList)) {
          allViews = candidateList;
        }
      } catch {
        // Permission-constrained or unpopulated engine — fall through to single-item lookup
      }
      const cachedMatches = allViews.filter(
        (v) => typeof v.Name === 'string' && v.Name.trim().toLowerCase() === normalizedTarget
      );
      if (cachedMatches.length > 0) {
        return this.selectAuthorizedViewByName(cachedMatches, contextUser, isSystemUser);
      }
      if (allViews.length === 0) {
        const cached = UserViewEngine.Instance.GetViewByName(viewName);
        if (cached) {
          return this.IsUserAuthorizedToViewSavedView(cached, contextUser, isSystemUser) ? cached : null;
        }
      }
    }
    const rv = provider as unknown as IRunViewProvider;
    const result = await rv.RunView<MJUserViewEntityExtended>({
      EntityName: 'MJ: User Views',
      // SECURITY: the view name is client-supplied and lands inside a SQL literal.
      ExtraFilter: "Name='" + EscapeSQLString(viewName) + "'",
    }, contextUser);
    if (result && result.Success && result.Results.length > 0) {
      return this.selectAuthorizedViewByName(result.Results, contextUser, isSystemUser);
    }
    return null;
  }

  /**
   * Resolves a User View by ID, consulting the in-memory {@link UserViewEngine} cache first
   * and falling back to an entity `Load()` only on a cache miss. Enforces per-caller view
   * authorization (M10) so cached views owned privately by another user are never executed.
   */
  protected async resolveUserViewByID(
    viewID: string,
    provider: DatabaseProviderBase,
    contextUser?: UserInfo,
    isSystemUser = false,
  ): Promise<MJUserViewEntityExtended | null> {
    if (UserViewEngine.Instance.Loaded) {
      const cached = UserViewEngine.Instance.GetViewById(viewID);
      if (cached) {
        return this.IsUserAuthorizedToViewSavedView(cached, contextUser, isSystemUser) ? cached : null;
      }
    }
    const viewInfo = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
    const loaded = await viewInfo.Load(viewID);
    if (!loaded) {
      return null;
    }
    return this.IsUserAuthorizedToViewSavedView(viewInfo, contextUser, isSystemUser) ? viewInfo : null;
  }

  async RunViewByNameGeneric(viewInput: RunViewByNameInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine, prepareWire = false) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunViewByNameGeneric received aggregates: viewName=${viewInput.ViewName}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const contextUser = this.GetUserFromPayload(userPayload);
      const viewInfo = await this.resolveUserViewByName(
        viewInput.ViewName,
        provider,
        contextUser,
        userPayload?.isSystemUser === true,
      );
      if (viewInfo) {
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
          viewInput.DataSource,
          viewInput.IncludeBinaryFields,
          viewInput.AlternateBaseView,
          viewInput.Properties,
          viewInput.SkipTotalRowCount,
          viewInput.Parameters,
          viewInput.Filter,
          prepareWire
        );
      }
      else {
        LogError(`RunViewByNameGeneric: View ${viewInput.ViewName} not found or access denied`);
        return null;
      }
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async RunViewByIDGeneric(viewInput: RunViewByIDInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine, prepareWire = false) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunViewByIDGeneric received aggregates: viewID=${viewInput.ViewID}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const contextUser = this.GetUserFromPayload(userPayload);
      const viewInfo = await this.resolveUserViewByID(
        viewInput.ViewID,
        provider,
        contextUser,
        userPayload?.isSystemUser === true,
      );
      if (!viewInfo) {
        return null;
      }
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
        viewInput.DataSource,
        viewInput.IncludeBinaryFields,
        viewInput.AlternateBaseView,
        viewInput.Properties,
        viewInput.SkipTotalRowCount,
        viewInput.Parameters,
        viewInput.Filter,
        prepareWire
      );
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  async RunDynamicViewGeneric(viewInput: RunDynamicViewInput, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine, prepareWire = false) {
    try {
      // Log aggregate input for debugging
      if (viewInput.Aggregates?.length) {
        LogStatus(`[ResolverBase] RunDynamicViewGeneric received aggregates: entityName=${viewInput.EntityName}, aggregateCount=${viewInput.Aggregates.length}, aggregates=${JSON.stringify(viewInput.Aggregates.map(a => ({ expression: a.expression, alias: a.alias })))}`);
      }

      const md = provider;
      const entity =
        typeof md.EntityByName === 'function'
          ? md.EntityByName(viewInput.EntityName)
          : md.Entities?.find((e) => e.Name.trim().toLowerCase() === viewInput.EntityName.trim().toLowerCase());
      if (!entity) throw new Error(`Entity ${viewInput.EntityName} not found in metadata`);

      const viewInfo: MJUserViewEntityExtended = {
        ID: '',
        Entity: entity.Name,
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
        viewInput.DataSource,
        viewInput.IncludeBinaryFields,
        viewInput.AlternateBaseView,
        undefined,
        viewInput.SkipTotalRowCount,
        viewInput.Parameters,
        viewInput.Filter,
        prepareWire
      );
    } catch (err) {
      console.log(err);
      return null;
    }
  }

  private buildFailedRunViewResult(errorMessage: string, clientSafe = false): RunViewResult {
    const result: RunViewResult = {
      Success: false,
      Results: [],
      UserViewRunID: '',
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 0,
      ErrorMessage: errorMessage,
    };
    return clientSafe ? MarkClientSafeRefusal(result) : result;
  }

  async RunViewsGeneric(
    viewInputs: (RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput)[],
    provider: DatabaseProviderBase,
    userPayload: UserPayload,
    prepareWire = false
  ) {
    const md = provider;
    const contextUser = this.GetUserFromPayload(userPayload);
    const results: (RunViewResult | null)[] = new Array(viewInputs.length).fill(null);
    const validParams: RunViewGenericParams[] = [];
    const validIndices: number[] = [];

    for (let i = 0; i < viewInputs.length; i++) {
      const viewInput = viewInputs[i];
      try {
        let viewInfo: MJUserViewEntityExtended | null = null;

        const isSystemCaller = userPayload?.isSystemUser === true;
        if (viewInput.ViewName) {
          viewInfo = await this.resolveUserViewByName(viewInput.ViewName, provider, contextUser, isSystemCaller);
          if (!viewInfo) {
            throw new Error(`View '${viewInput.ViewName}' not found or access denied`);
          }
          if (viewInput.EntityName && viewInput.EntityName.trim().toLowerCase() !== (viewInfo.Entity ?? '').trim().toLowerCase()) {
            throw new Error(
              `EntityName '${viewInput.EntityName}' does not match resolved User View entity '${viewInfo.Entity}'`
            );
          }
          viewInput.EntityName = viewInfo.Entity;
        } else if (viewInput.ViewID) {
          viewInfo = await this.resolveUserViewByID(viewInput.ViewID, provider, contextUser, isSystemCaller);
          if (!viewInfo) {
            throw new Error(`View '${viewInput.ViewID}' not found or access denied`);
          }
          if (viewInput.EntityName && viewInput.EntityName.trim().toLowerCase() !== (viewInfo.Entity ?? '').trim().toLowerCase()) {
            throw new Error(
              `EntityName '${viewInput.EntityName}' does not match resolved User View entity '${viewInfo.Entity}'`
            );
          }
          viewInput.EntityName = viewInfo.Entity;
        } else if (viewInput.EntityName) {
          const requestedEntityName = viewInput.EntityName;
          const entity =
            typeof md.EntityByName === 'function'
              ? md.EntityByName(requestedEntityName)
              : md.Entities?.find((e) => e.Name.trim().toLowerCase() === requestedEntityName.trim().toLowerCase());
          if (!entity) {
            throw new Error(`Entity ${requestedEntityName} not found in metadata`);
          }
          viewInput.EntityName = entity.Name;

          // only providing a few bits of data here, but it's enough to get the view to run
          viewInfo = {
            ID: '',
            Entity: entity.Name,
            EntityID: entity.ID,
            EntityBaseView: entity.BaseView,
          } as MJUserViewEntityExtended;
        } else {
          throw new Error('Unable to determine input type');
        }

        validParams.push({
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
          includeBinaryFields: viewInput.IncludeBinaryFields,
          skipTotalRowCount: viewInput.SkipTotalRowCount,
          alternateBaseView: viewInput.AlternateBaseView,
          properties: viewInput.Properties,
          parameters: viewInput.Parameters,
          filter: viewInput.Filter,
        });
        validIndices.push(i);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === FieldSecurityError.ErrorName) {
          throw err;
        }
        // Isolate per-view resolution/validation failures so one invalid item in a coalesced
        // RunViews batch does not fail unrelated callers sharing the same request.
        LogError(err);
        results[i] = this.buildFailedRunViewResult(err instanceof Error ? err.message : 'Unknown error occurred', IsClientSafeRefusal(err));
      }
    }

    if (validParams.length === 0) {
      return results as RunViewResult[];
    }

    const validWireInputs = prepareWire ? validIndices.map((idx) => viewInputs[idx]) : undefined;
    const executedResults: RunViewResult[] = await this.RunViewsGenericInternal(validParams, validWireInputs);
    for (let j = 0; j < validIndices.length; j++) {
      results[validIndices[j]] = executedResults[j] ?? this.buildFailedRunViewResult('Failed to execute view');
    }
    return results as RunViewResult[];
  }

  /**
   * What an entity event may carry to a CloudEvents sink or a log line.
   *
   * The whole row for an entity whose row any reader may see in full. Otherwise (see
   * {@link EventMayCarryRowValues}) only the primary key and the names of the fields that changed:
   * the sink is outside MemberJunction with no reader to project the row for, and these events fire
   * for server-internal saves too, whose objects hold every column, decrypted.
   */
  protected EntityEventPayload(baseEntity: BaseEntity, changedFieldNames?: string[]): Record<string, unknown> {
    const entityInfo = baseEntity.EntityInfo;
    if (this.EventMayCarryRowValues(entityInfo)) {
      // fls-guard: entity without restricted fields and not the audit trail; whole row is the documented payload
      return baseEntity.GetAll();
    }
    return {
      // Read through Get() rather than PrimaryKey, which builds every field object of a raw-mode record.
      PrimaryKey: (entityInfo.PrimaryKeys ?? []).map((pk) => ({ FieldName: pk.Name, Value: baseEntity.Get(pk.Name) })),
      // A completed save has already rebased the object, so nothing on it is dirty: the event
      // carries the names the save wrote. Other events (save_started) still read them off the object.
      // GetDirtyFieldNames answers without building field objects for a record still in raw mode.
      ChangedFields: changedFieldNames ?? baseEntity.GetDirtyFieldNames(),
    };
  }

  /**
   * Whether an event about this entity may carry its field values, which no projection narrows per
   * reader. Never for an entity under field-level security (its own flag or an IS-A ancestor's), one
   * with a declared column some reader can be denied, one with an encrypted field the API may not
   * decrypt (its own or inherited), or `MJ: Record Changes`, whose payload columns hold other
   * entities' values.
   */
  protected EventMayCarryRowValues(entityInfo: EntityInfo | null | undefined): boolean {
    return !entityInfo?.EffectiveReadFieldSecurityApplies
      && !HidesEncryptedFieldsFromAPI(entityInfo)
      && !RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo);
  }

  private static _priorEmittedData: {Entity: string, PKey: CompositeKey}[] = [];
  protected async EmitCloudEvent({ component, event, eventCode, args }: MJEvent) {
    if (ResolverBase._emit && event === MJEventType.ComponentEvent && eventCode === BaseEntity.BaseEventCode) {
      const extendedType = args instanceof BaseEntityEvent ? `.${args.type}` : '';
      const type = `MemberJunction.${event}${extendedType}`;
      const source = `${process.env.CLOUDEVENTS_SOURCE ?? 'MemberJunction'}`;
      const subject = args instanceof BaseEntityEvent ? args.baseEntity.EntityInfo.CodeName : undefined;
      const data = args?.baseEntity ? this.EntityEventPayload(args.baseEntity, args.ChangedFieldNames) : {};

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
      const isImpersonatedRequest = GetImpersonationSession(userPayload) !== null;
      const userInfo = isImpersonatedRequest
        ? payloadUser
        : (payloadUser && payloadUser.UserRoles && payloadUser.UserRoles.length > 0)
          ? payloadUser
          : UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload.email.toLowerCase().trim());
      if (!userInfo) {
        throw new Error(`User ${userPayload.email} not found in metadata`);
      }

      if (isImpersonatedRequest && IsEntityForbiddenDuringImpersonation(entityInfo.Name, userInfo, entityInfo)) {
        throw new AuthorizationError(
          `Access to '${entityInfo.Name}' is prohibited during user impersonation sessions.`
        );
      }

      if (entityInfo.Name === 'MJ: User Connected Account Tokens') {
        const sysId = UserCache.Instance.GetSystemUser()?.ID;
        const isStrictSystem = Boolean(
          (sysId && UUIDsEqual(userInfo.ID, sysId)) ||
            WellKnownUserSource.Instance.IsSystemUser(userInfo)
        );
        if (!isStrictSystem) {
          throw new AuthorizationError(
            `Access to '${entityInfo.Name}' is restricted to System.`
          );
        }
      }

      const userPermissions = entityInfo.GetUserPermisions(userInfo);
      if (!userPermissions.CanRead) {
        throw new EntityReadPermissionError(`User ${userPayload.email} does not have read permissions on ${entityInfo.Name}`);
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
    options?: { LeaveUnparseableToProvider?: boolean },
  ): void {
    if (!clause?.trim()) return;

    // The balance and backslash checks run before the shared screen: it parses the fragment
    // inside its own parentheses, so it cannot see a fragment that closes the parentheses the
    // provider and the tenant hook splice it into.
    const dialect = this.dialectForProvider(provider);
    if (SQLParser.HasStackedStatements(clause, dialect)) {
      throw new Error(`Invalid ${label}: multiple statements are not permitted in client-supplied filters`);
    }
    const balance = IsBalancedSQLFragment(clause, dialect);
    if (!balance.IsBalanced) {
      throw new Error(`Invalid ${label}: ${balance.Reason}`);
    }
    if (this.hasBackslashInQuotes(clause, dialect)) {
      throw new Error(`Invalid ${label}: a backslash inside a quoted string or identifier is not permitted in client-supplied filters`);
    }

    const protectedBaseTables = ClientClauseScreen.ProtectedBaseTablesOf?.(provider);
    const screenOptions = protectedBaseTables
      ? { ...options, ProtectedBaseTables: protectedBaseTables }
      : options;
    ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, label, provider?.Entities ?? [], dialect, user, screenOptions);
    this.assertClauseSubqueriesAllowedForImpersonation(clause, dialect, provider, user, label);
  }

  /**
   * Blocks SQL subquery smuggling (e.g. `ExtraFilter: "EXISTS (SELECT 1 FROM __mj.vwCredentials ...)"`)
   * against sensitive entities during user impersonation sessions, even if the target user's role
   * otherwise holds unscoped `CanRead` on that entity.
   */
  private assertClauseSubqueriesAllowedForImpersonation(
    clause: string,
    dialect: SQLParserDialect,
    provider: IMetadataProvider | undefined,
    user: UserInfo | undefined,
    label: string
  ): void {
    if (!GetImpersonationSession(user) || !/\bselect\b/i.test(clause)) {
      return;
    }
    const wrapped = `SELECT 1 WHERE (${clause})`;
    const parsed = StrictFragmentValidator.ValidateReadOnlyStatement(wrapped, dialect, { CollectReads: true });
    if (!parsed.IsValid || !parsed.Reads) {
      throw new Error(`Invalid ${label}: subquery rejected under user impersonation`);
    }
    const allowed = this.entityBaseViewAllowList(provider);
    for (const relation of parsed.Reads.Relations) {
      if (relation.IsCTEReference) continue;
      this.assertRelationNotForbiddenForImpersonation(allowed, relation, user, label);
    }
  }

  private assertRelationNotForbiddenForImpersonation(
    allowed: EntityBaseViewAllowList,
    relation: StrictStatementReads['Relations'][number],
    user: UserInfo | undefined,
    label: string
  ): void {
    if (!GetImpersonationSession(user)) {
      return;
    }
    const entity = ClientClauseScreen.AssertRelationReadable(allowed, relation, label, user);
    if (entity && IsEntityForbiddenDuringImpersonation(entity.Name, user, entity)) {
      throw new Error(
        `Invalid ${label}: reading '${entity.Name}' is prohibited during user impersonation sessions`
      );
    }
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
   * (`StrictFragmentValidator.ValidateReadOnlyStatement`). The statement is refused when that walk does not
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
    const protectedBaseTables = ClientClauseScreen.ProtectedBaseTablesOf?.(provider);
    if (protectedBaseTables) {
      ClientClauseScreen.AssertStatementRelationsAllowListed(sqlText, provider?.Entities ?? [], dialect, {
        ProtectedBaseTables: protectedBaseTables,
        Label: label,
      });
    }
    ClientClauseScreen.AssertNoIdentifierAliasNames(sqlText, dialect, label);
    const reads = this.strictReadOnlyStatementReads(sqlText, dialect, label);
    ClientClauseScreen.AssertEverySelectAccountedFor(sqlText, dialect, reads, label);
    const allowed = this.entityBaseViewAllowList(provider);
    for (const relation of reads.Relations) {
      if (relation.IsCTEReference) continue;
      const entity = ClientClauseScreen.AssertRelationReadable(allowed, relation, label, user);
      if (entity && GetImpersonationSession(user) && IsEntityForbiddenDuringImpersonation(entity.Name, user, entity)) {
        throw new Error(
          `Invalid ${label}: reading '${entity.Name}' is prohibited during user impersonation sessions`
        );
      }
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
   */
  protected screenClientViewClauses(
    clauses: {
      extraFilter?: string | null;
      orderBy?: string | null;
      userSearchString?: string | null;
      overrideExcludeFilter?: string | null;
      aggregates?: AggregateExpression[] | null;
    },
    provider?: IMetadataProvider,
    user?: UserInfo,
  ): void {
    try {
      this.assertClientClauseUsesEntityBaseViews(clauses.extraFilter, 'ExtraFilter', provider, user);
      this.assertClientClauseUsesEntityBaseViews(clauses.orderBy, 'OrderBy', provider, user);
      this.assertClientClauseUsesEntityBaseViews(clauses.overrideExcludeFilter, 'OverrideExcludeFilter', provider, user);
      for (const aggregate of clauses.aggregates ?? []) {
        this.assertClientClauseUsesEntityBaseViews(aggregate?.expression, 'Aggregate', provider, user, { LeaveUnparseableToProvider: true });
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name !== FieldSecurityError.ErrorName &&
          /^Invalid (ExtraFilter|OrderBy|OverrideExcludeFilter|Aggregate): /.test(err.message)) {
        throw MarkClientSafeRefusal(err);
      }
      throw err;
    }
  }

  /**
   * True when a string literal or quoted identifier in `clause`, read the way the database reads
   * it, contains a backslash (see {@link assertClientClauseUsesEntityBaseViews}).
   */
  private hasBackslashInQuotes(clause: string, dialect: SQLParserDialect): boolean {
    return LexSQL(clause, dialect).some((t) => (t.Kind === 'string' || t.Kind === 'identifier') && t.Text.includes('\\'));
  }

  /**
   * Parses a whole statement with the strict validator and returns what it reads; throws unless it
   * is one plain read-only SELECT with no write or DDL at any depth.
   */
  private strictReadOnlyStatementReads(sqlText: string, dialect: SQLParserDialect, label: string): StrictStatementReads {
    const result = StrictFragmentValidator.ValidateReadOnlyStatement(sqlText, dialect, { CollectReads: true });
    if (result.Refusal === 'NestedWrite') {
      throw new Error(`Invalid ${label}: write/DDL nested in a subquery is not permitted`);
    }
    if (!result.IsValid || !result.Reads) {
      const reason = result.Reason?.trim();
      const fallback = `Invalid ${label}: not a safe read-only statement — refusing under uncertainty`;
      throw new Error(reason ? `${fallback} (${reason})` : fallback);
    }
    return result.Reads;
  }

  private dialectForProvider(provider?: IMetadataProvider): SQLParserDialect {
    return ClientClauseScreen.DialectFor(provider);
  }

  /** The entity base-view allow-list for a provider's entities. */
  private entityBaseViewAllowList(provider?: IMetadataProvider): EntityBaseViewAllowList {
    return ClientClauseScreen.BuildEntityBaseViewAllowList(provider?.Entities ?? []);
  }

  /**
   * Validates and normalizes a client-supplied {@link RunViewParameters} map at the GraphQL boundary
   * using the shared {@link NormalizeRunViewParameters} validator from `@memberjunction/core`.
   */
  protected sanitizeRunViewParameters(raw: RunViewParameters | undefined): RunViewParameters | undefined {
    try {
      const normalized = NormalizeRunViewParameters(raw);
      if (normalized.size === 0) {
        return undefined;
      }
      return Object.fromEntries(normalized);
    } catch (err: unknown) {
      if (err instanceof Error && /^(?:Invalid RunViewParams\.Parameters: |(?:Invalid|Duplicate) RunView parameter |RunView parameter '@[^']+' cannot be an empty array)/.test(err.message)) {
        throw MarkClientSafeRefusal(err);
      }
      throw err;
    }
  }

  /**
   * Parses a client-supplied JSON string into a {@link CompositeFilterDescriptor}.
   */
  protected parseStructuredRunViewFilter(raw: string | undefined | null): CompositeFilterDescriptor | undefined {
    if (!raw || !raw.trim()) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw MarkClientSafeRefusal(new Error('Invalid RunView Filter: must be a valid JSON-encoded CompositeFilterDescriptor.'));
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw MarkClientSafeRefusal(new Error('Invalid RunView Filter: must be a JSON object representing a CompositeFilterDescriptor.'));
    }
    const candidate = parsed as { logic?: unknown; filters?: unknown };
    if (candidate.logic !== 'and' && candidate.logic !== 'or') {
      throw MarkClientSafeRefusal(new Error("Invalid RunView Filter: root 'logic' must be 'and' or 'or'."));
    }
    if (!Array.isArray(candidate.filters)) {
      throw MarkClientSafeRefusal(new Error("Invalid RunView Filter: root 'filters' must be an array."));
    }
    return parsed as CompositeFilterDescriptor;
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
    dataSource?: 'Live' | 'Materialized',
    includeBinaryFields?: boolean,
    alternateBaseView?: string,
    properties?: ViewPropertyValues,
    skipTotalRowCount?: boolean,
    parameters?: RunViewParameters,
    filter?: string,
    prepareWire = false
  ) {
    try {
      if (!viewInfo || !userPayload) return null;

      const sanitizedParameters = this.sanitizeRunViewParameters(parameters);
      const parsedFilter = this.parseStructuredRunViewFilter(filter);

      // Prefer the authenticated session's payload user — it is the authoritative per-request
      // identity and (for magic-link sessions) carries the per-session resource scope / synthesized
      // roles that drive RLS. The cached lookup is a fallback for paths where the payload user
      // isn't populated. For normal users the two are the same instance, so this is a no-op.
      const user = this.GetUserFromPayload(userPayload)
        ?? UserCache.Users.find((u) => u.Email.toLowerCase().trim() === userPayload?.email.toLowerCase().trim());
      if (!user) throw new Error(`User ${userPayload?.email} not found in metadata`);

      // Defense-in-depth (M10): re-verify saved-view authorization before executing or saving results.
      if (viewInfo.ID) {
        const isSystemCaller = userPayload?.isSystemUser === true;
        if (!this.IsUserAuthorizedToViewSavedView(viewInfo, user, isSystemCaller)) {
          return this.buildFailedRunViewResult('Access denied to saved view', true);
        }
        if (saveViewResults === true && !this.IsUserAuthorizedToSaveViewResults(viewInfo, user, isSystemCaller)) {
          return this.buildFailedRunViewResult('Access denied: cannot save view results for this view', true);
        }
      }

      // SECURITY: GraphQL ExtraFilter may contain IN (SELECT … FROM <base view>).
      // Screen at this boundary: parse, reject writes, allow only entity BaseViews the
      // acting user can read (subqueries do not inherit the top entity's permission check).
      this.screenClientViewClauses(
        { extraFilter, orderBy, userSearchString, overrideExcludeFilter, aggregates },
        provider as unknown as IMetadataProvider,
        user,
      );

      // Check API key scope authorization for view operations
      await this.CheckAPIKeyScopeAuthorization('view:run', viewInfo.Entity, userPayload);

      const md = provider

      const entityInfo = typeof md.EntityByName === 'function'
        ? md.EntityByName(viewInfo.Entity)
        : md.Entities.find(e => e.Name === viewInfo.Entity);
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
          ViewEntity: viewInfo.ID ? viewInfo : undefined,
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
          IncludeBinaryFields: includeBinaryFields,
          SkipTotalRowCount: skipTotalRowCount,
          AlternateBaseView: alternateBaseView,
          Properties: properties,
          Parameters: sanitizedParameters,
          Filter: parsedFilter,
          TimeZone: userPayload?.TimeZone,
          PreserveRestrictedApiCiphertext: true,
          ReadOnlyColumnarResult: prepareWire && this.canReuseViewRows(entityInfo),
        },
        user
      ).catch((err: unknown) => ClientSafeViewFailure(err, viewInfo.Entity));
      result = ClientSafeViewResult(result, viewInfo.Entity);

      // A refresh can replace the metadata while RunView is awaiting the database.
      // Check the current policy, just as ArrayFilterEncryptedFieldsForAPI does.
      const body = prepareWire && result?.Success && result.Results?.length
        ? this.tryPrepareViewBody(result.Results, md.EntityByName?.(viewInfo.Entity))
        : undefined;
      if (body) {
        const prepared = { ...result, Results: [], [MappedViewBody]: body };
        result = prepared;
      }
      if (result && typeof result === 'object') {
        Object.defineProperty(result, '_resolvedViewEntity', {
          value: viewInfo,
          enumerable: false,
          configurable: true,
          writable: true,
        });
      }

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
      if (result?.Success && result.Results?.length) {
        result.Results = result.Results.map(r => SharedFieldMapper.MapFields({ ...r }));
        // Filter encrypted fields before sending to API client
        await this.ArrayFilterEncryptedFieldsForAPI(
          viewInfo.Entity,
          result.Results as Record<string, unknown>[],
          user,
          md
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
  protected async RunViewsGenericInternal(
    params: RunViewGenericParams[],
    wireInputs?: readonly Pick<RunDynamicViewInput, 'WireFormat'>[]
  ): Promise<RunViewResult[]> {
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

      // Transform parameters, isolating per-view clause-screen / validation errors so one bad item
      // in a coalesced batch returns Success: false only for its own slot and never reaches the DB
      // provider, while valid sibling views still execute normally.
      const finalResults: (RunViewResult | null)[] = new Array(params.length).fill(null);
      const validIndices: number[] = [];

      for (let i = 0; i < params.length; i++) {
        const param = params[i];
        try {
          const itemUser = (param.userPayload ? this.GetUserFromPayload(param.userPayload) : null) ?? contextUser;
          // Defense-in-depth (M10): enforce saved-view read & SaveViewResults authorization in batch execution too.
          if (param.viewInfo?.ID) {
            const isSystemCaller = param.userPayload?.isSystemUser === true;
            if (!this.IsUserAuthorizedToViewSavedView(param.viewInfo, itemUser ?? undefined, isSystemCaller)) {
              finalResults[i] = this.buildFailedRunViewResult('Access denied to saved view', true);
              continue;
            }
            if (param.saveViewResults === true && !this.IsUserAuthorizedToSaveViewResults(param.viewInfo, itemUser ?? undefined, isSystemCaller)) {
              finalResults[i] = this.buildFailedRunViewResult('Access denied: cannot save view results for this view', true);
              continue;
            }
          }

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
            itemUser ?? undefined,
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

          const sanitizedParameters = this.sanitizeRunViewParameters(param.parameters);
          const parsedFilter = this.parseStructuredRunViewFilter(param.filter);

          // Build parameters
          runViewParams.push({
            ViewID: param.viewInfo.ID,
            ViewName: param.viewInfo.Name,
            ViewEntity: param.viewInfo.ID ? param.viewInfo : undefined,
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
            IncludeBinaryFields: param.includeBinaryFields,
            SkipTotalRowCount: param.skipTotalRowCount,
            AlternateBaseView: param.alternateBaseView,
            Properties: param.properties,
            Parameters: sanitizedParameters,
            Filter: parsedFilter,
            TimeZone: param.userPayload?.TimeZone,
            PreserveRestrictedApiCiphertext: true,
            ReadOnlyColumnarResult: !!wireInputs?.[i] &&
              this.canReuseViewRows(md.EntityByName(param.viewInfo.Entity)),
          });
          validIndices.push(i);
        } catch (err: unknown) {
          if (err instanceof Error && err.name === FieldSecurityError.ErrorName) {
            throw err;
          }
          LogError(err);
          finalResults[i] = this.buildFailedRunViewResult(err instanceof Error ? err.message : 'Unknown error occurred', IsClientSafeRefusal(err));
        }
      }

      if (runViewParams.length === 0) {
        return finalResults as RunViewResult[];
      }

      // Fix #4: Run only the validated views in a single batch through RunViews
      const runViewResults: RunViewResult[] = await rv.RunViews(runViewParams, contextUser).catch((err: unknown) => {
        const failed = ClientSafeViewFailure(err);
        return runViewParams.map(() => failed);
      });

      // Process results and stitch them back into their original batch slots
      for (let j = 0; j < validIndices.length; j++) {
        const origIndex = validIndices[j];
        const runViewResult = ClientSafeViewResult(runViewResults[j], params[origIndex]?.viewInfo?.Entity);
        if (runViewResult?.Success && runViewResult.Results?.length) {
          const entityName = params[origIndex]?.viewInfo?.Entity;
          if (entityName && wireInputs?.[origIndex]) {
            const body = this.tryPrepareViewBody(runViewResult.Results, md.EntityByName(entityName));
            if (body) {
              const prepared = { ...runViewResult, Results: [], [MappedViewBody]: body };
              finalResults[origIndex] = prepared;
              continue;
            }
          }
          // Copy-then-map, same reason as the single-view path above: these rows
          // are cache-held references and MapFields renames keys in place.
          runViewResult.Results = runViewResult.Results.map(r => SharedFieldMapper.MapFields({ ...r }));
          // Filter encrypted fields before sending to API client
          if (entityName && contextUser) {
            await this.ArrayFilterEncryptedFieldsForAPI(
              entityName,
              runViewResult.Results as Record<string, unknown>[],
              contextUser,
              md
            );
          }
        }
        finalResults[origIndex] = runViewResult ?? this.buildFailedRunViewResult('Failed to execute view');
      }

      return finalResults as RunViewResult[];
    } catch (err) {
      // Fix #9: Structured error logging with less verbosity
      console.log(err);
      throw err;
    }
  }

  private canReuseViewRows(entity: EntityInfo | undefined): boolean {
    return this.ArrayFilterEncryptedFieldsForAPI === ResolverBase.prototype.ArrayFilterEncryptedFieldsForAPI
      && CanMemoizeMappedView(entity);
  }

  private tryPrepareViewBody(rows: Record<string, unknown>[], entity: EntityInfo | undefined) {
    // A subclass may apply additional per-request filtering even on an unencrypted entity.
    return this.ArrayFilterEncryptedFieldsForAPI === ResolverBase.prototype.ArrayFilterEncryptedFieldsForAPI
      ? PrepareMappedWireView(rows, entity)
      : undefined;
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

    let baseClause: string;
    if (typeof provider.RewriteRowFilterForTargetRelation === 'function' && entityInfo.BaseView) {
      const rawClause = entityInfo.GetEffectiveRowFilterWhereClause(user, type, '');
      const rewrittenClause = rawClause
        ? provider.RewriteRowFilterForTargetRelation(rawClause, entityInfo, entityInfo.BaseView, entityInfo.SchemaName, user)
        : '';
      baseClause = rewrittenClause
        ? `${returnPrefix && returnPrefix.length > 0 ? returnPrefix + ' ' : ''}${rewrittenClause}`
        : '';
    } else {
      baseClause = entityInfo.GetEffectiveRowFilterWhereClause(user, type, returnPrefix);
    }
    if (
      entityInfo.Name === 'MJ: User Connected Account Tokens' ||
      entityInfo.Name === 'MJ: User Connected Accounts' ||
      entityInfo.Name === 'MJ: User Work Surface Preferences' ||
      entityInfo.Name === 'MJ: Work Activities'
    ) {
      const sysId = UserCache.Instance.GetSystemUser()?.ID;
      const isStrictSystem = Boolean(
        (sysId && UUIDsEqual(user.ID, sysId)) ||
          WellKnownUserSource.Instance.IsSystemUser(user)
      );
      if (!isStrictSystem) {
        const guardClause =
          entityInfo.Name === 'MJ: User Connected Account Tokens'
            ? '(1 = 0)'
            : entityInfo.Name === 'MJ: Work Activities'
              ? `(${provider.QuoteIdentifier('OwnerUserID')} = '${EscapeSQLString(user.ID)}')`
              : `(${provider.QuoteIdentifier('UserID')} = '${EscapeSQLString(user.ID)}')`;
        if (!baseClause || baseClause.trim().length === 0) {
          return `${returnPrefix} ${guardClause}`;
        }
        return `${baseClause} AND ${guardClause}`;
      }
    }
    return baseClause;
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

      const impersonationSession = GetImpersonationSession(userPayload) ?? GetImpersonationSession(userInfo);
      if (impersonationSession) {
        const impersonationMeta = {
          actorUserId: impersonationSession.actorUserId,
          targetUserId: impersonationSession.targetUserId,
          apiKeyId: impersonationSession.apiKeyId,
          mode: impersonationSession.mode,
        };
        let mergedDetails: Record<string, unknown> = { impersonation: impersonationMeta };
        if (details) {
          try {
            const parsed: unknown = JSON.parse(details);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              mergedDetails = { ...(parsed as Record<string, unknown>), impersonation: impersonationMeta };
            } else {
              mergedDetails = { originalDetails: details, impersonation: impersonationMeta };
            }
          } catch {
            mergedDetails = { originalDetails: details, impersonation: impersonationMeta };
          }
        }
        auditLog.Details = JSON.stringify(mergedDetails);
        auditLog.Description = `${auditLogTypeName} [Impersonated by ActorUserID=${impersonationSession.actorUserId ?? 'unknown'}, APIKeyID=${impersonationSession.apiKeyId}, Mode=${impersonationSession.mode}]`;
      } else if (details) {
        auditLog.Details = details;
      }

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

  protected safeFirstArrayElement<T>(arr: T[]) {
    if (arr && arr.length > 0) {
      return arr[0];
    }
    return null;
  }

  protected packageSPParam(paramValue: string | number | boolean | Date | null | undefined, quoteString: string) {
    return paramValue === null || paramValue === undefined ? null : quoteString + String(paramValue) + quoteString;
  }

  private findCachedUserByEmail(email: string): UserInfo | undefined {
    const cacheInstance = UserCache.Instance;
    if (cacheInstance && typeof cacheInstance.UserByEmail === 'function') {
      return cacheInstance.UserByEmail(email);
    }
    const normalizedTarget = email.toLowerCase().trim();
    const fallbackUsers = cacheInstance?.Users ?? UserCache.Users;
    return fallbackUsers?.find((u) => u.Email?.toLowerCase().trim() === normalizedTarget);
  }

  protected GetUserFromEmail(email: string): UserInfo | undefined {
    return email ? this.findCachedUserByEmail(email) : undefined;
  }
  protected GetUserFromPayload(userPayload: UserPayload): UserInfo | undefined {
    if (!userPayload) 
      return undefined;

    if (userPayload.userRecord)
      return userPayload.userRecord; // if we have a user record, use that directly

    if (!userPayload.email) 
      return undefined;

    return this.findCachedUserByEmail(userPayload.email);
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
   * `cacheSettings.recordDataBroadcastEntities`, and never for one with restricted fields —
   * this event reaches every connected client unprojected, so the row would otherwise be readable
   * by sessions that could not read the record or its restricted fields.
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
          // fls-guard: MayBroadcastRecordData refuses entities with restricted fields and Record Changes
          ? JSON.stringify(entityObject.GetAll())
          : undefined,
    });
  }

  /**
   * Publishes a push-status update to the client on {@link PUSH_STATUS_UPDATES_TOPIC}, stamping the
   * owner key of `userPayload` (`StatusUpdateOwnerID`: the request's user, or the widget guest an
   * elevated payload stands in for) so the subscription filter can bind delivery to identity (see B49 /
   * `StatusUpdatesFilter`). The ergonomic wrapper every resolver should use instead of calling
   * `pubSub.publish` on the topic directly — it makes omitting identity impossible. Non-resolver
   * publishers (services, the liveness heartbeat) call the shared `PublishStatusUpdate()` function
   * directly with an explicit `ownerUserId`.
   */
  protected PublishStatusUpdate(pubSub: PubSubEngine, sessionId: string, message: string | undefined, userPayload: UserPayload): void {
    PublishStatusUpdate(pubSub, {
      sessionId,
      ownerUserId: StatusUpdateOwnerID(userPayload),
      message,
    });
  }

  private static ensureSharedEventListener(): void {
    if (ResolverBase.getSharedSubscription()) {
      return;
    }
    LogDebug(`ResolverBase.ensureSharedEventListener: Subscribing shared MJGlobal listener`);
    const sub = MJGlobal.Instance.GetEventListener(false).subscribe(async (event: MJEvent) => {
      if (!event) {
        return;
      }
      const baseEntity = event.args?.baseEntity as BaseEntity | undefined;
      const entityName = baseEntity?.EntityInfo?.Name;
      if (!entityName) {
        return;
      }

      const sharedMap = ResolverBase.getSharedEntityListeners();
      const entry = sharedMap.get(entityName);
      if (!entry) {
        return;
      }

      const eventNow = Date.now();
      for (const [sKey, session] of entry.Sessions) {
        if (eventNow - session.lastSeenAt > ACTIVE_ENTITY_SESSION_TTL_MS) {
          entry.Sessions.delete(sKey);
        }
      }

      if (entry.Sessions.size === 0) {
        sharedMap.delete(entityName);
        if (sharedMap.size === 0) {
          const activeSub = ResolverBase.getSharedSubscription();
          if (activeSub) {
            activeSub.unsubscribe();
            ResolverBase.setSharedSubscription(null);
          }
        }
        return;
      }

      const baseEntityValues = baseEntity
        ? entry.Resolver.EntityEventPayload(baseEntity, event.args instanceof BaseEntityEvent ? event.args.ChangedFieldNames : undefined)
        : null;
      const eventToLog = { entityName, baseEntity: baseEntityValues, event: event.event, eventCode: event.eventCode };
      LogDebug(`ResolverBase.ListenForEntityMessages: Received Event from within shared MJGlobal callback. Will call EmitCloudEvent() next\nEvent data:\n${JSON.stringify(eventToLog)}`);
      await entry.Resolver.EmitCloudEvent(event);
      LogDebug(`ResolverBase.ListenForEntityMessages: EmitCloudEvent() completed successfully`);

      if (event.args && event.args instanceof BaseEntityEvent) {
        let serializedMessage: string | undefined;
        for (const [, session] of entry.Sessions) {
          if (entry.Resolver.EntityEventBelongsToSession(event.args, session.userPayload)) {
            LogDebug('ResolverBase.ListenForEntityMessages: About to publish PUSH_STATUS_UPDATES_TOPIC');
            serializedMessage ??= entry.Resolver.EntityStatusMessage(event.args);
            entry.Resolver.PublishStatusUpdate(session.pubSub, session.userPayload.sessionId, serializedMessage, session.userPayload);
          }
        }
      }
    });
    ResolverBase.setSharedSubscription(sub);
  }

  protected ListenForEntityMessages(entityObject: BaseEntity, pubSub: PubSubEngine, userPayload: UserPayload) {
    const uniqueKey = entityObject?.EntityInfo?.Name;
    if (!uniqueKey) {
      return;
    }
    const now = Date.now();
    const sharedMap = ResolverBase.getSharedEntityListeners();

    let entry = sharedMap.get(uniqueKey);
    if (!entry) {
      entry = { Resolver: this, Sessions: new Map<string, ActiveEntitySessionListener>() };
      sharedMap.set(uniqueKey, entry);
    } else {
      entry.Resolver = this;
      // Opportunistically evict expired session entries and enforce a safe per-entity cap
      for (const [key, session] of entry.Sessions) {
        if (now - session.lastSeenAt > ACTIVE_ENTITY_SESSION_TTL_MS) {
          entry.Sessions.delete(key);
        }
      }
      if (entry.Sessions.size >= ACTIVE_ENTITY_SESSION_MAX_PER_ENTITY) {
        const oldestKey = entry.Sessions.keys().next().value;
        if (oldestKey !== undefined) {
          entry.Sessions.delete(oldestKey);
        }
      }
    }

    if (userPayload) {
      const sessionKey = userPayload.sessionId
        ? `${userPayload.userRecord?.ID ?? ''}:${userPayload.sessionId}`
        : (userPayload.userRecord?.ID ?? '__anonymous__');
      entry.Sessions.set(sessionKey, { pubSub, userPayload, lastSeenAt: now });
    }

    ResolverBase.ensureSharedEventListener();
  }

  /**
   * Whether an entity event may be relayed to the session whose call created the listener. The
   * listener is shared by every caller in the process for that entity, so an event raised by an
   * object loaded for another user (or for the system user) is never relayed to this session.
   */
  protected EntityEventBelongsToSession(event: BaseEntityEvent, userPayload: UserPayload): boolean {
    const sessionUserId = userPayload?.userRecord?.ID;
    const objectUserId = event.baseEntity?.ContextCurrentUser?.ID;
    return Boolean(sessionUserId && objectUserId && UUIDsEqual(sessionUserId, objectUserId));
  }

  /**
   * The status message relayed for an entity event: the entity, key and event type. The event's
   * payload is included only when it cannot carry restricted values: never for a delete (its payload
   * is the whole deleted row) or an entity {@link EventMayCarryRowValues} refuses.
   */
  protected EntityStatusMessage(event: BaseEntityEvent): string {
    const entityInfo = event.baseEntity.EntityInfo;
    const mayCarryPayload = event.type !== 'delete' && this.EventMayCarryRowValues(entityInfo);
    return JSON.stringify({
      status: 'OK',
      type: 'EntityObjectStatusMessage',
      entityName: entityInfo.Name,
      primaryKey: event.baseEntity.PrimaryKey,
      eventType: event.type,
      message: mayCarryPayload ? event.payload : undefined,
    });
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
    return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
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
      // Field-level security: refuse a key the caller may not read, or that names no field, before
      // anything is applied (the same gate as the update path).
      AssertClientInputWritableForUser(entityObject.EntityInfo, fieldsForSet, this.GetUserFromPayload(userPayload));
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
        // fls-guard: MapFieldNamesToCodeNames drops the fields the caller may not read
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
    });
  }

  // Before/After CREATE Event Hooks for Sub-Classes to Override
  protected async BeforeCreate(provider: DatabaseProviderBase, input: any): Promise<boolean> {
    return true;
  }
  protected async AfterCreate(provider: DatabaseProviderBase, input: any) {}

  protected async UpdateRecord(entityName: string, input: any, provider: DatabaseProviderBase, userPayload: UserPayload, pubSub: PubSubEngine) {
    return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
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
      // fabricated by construction (the field was absent from every payload the client ever
      // received), so the input is refused before anything applies it. When any field is
      // denied we also force the truth-load branch below, so the denied columns keep what the
      // database holds rather than anything derived from the client's OldValues.
      const hasDeniedReadFields = this.AssertClientInputFieldSecurity(entityInfo, userInfo, input, clientNewValues);
      // The audit-trail equivalent. Its `true` matters most on THIS entity: 'MJ: Record Changes'
      // has TrackRecordChanges off, so without it a client sending OldValues takes the branch below
      // that hydrates from those values — never loading what the database actually holds.
      const hasNarrowedAuditPayload = this.StripRecordChangePayloadFromClientInput(entityInfo, userInfo, input, clientNewValues);

      let concurrencyBaseline: Record<string, unknown> | undefined;
      if (this.MustLoadTruthFromDatabase(entityInfo, input, hasDeniedReadFields, hasNarrowedAuditPayload, userInfo)) {
        // We get here because the entity tracks record changes, OR the client did not provide OldValues,
        // OR field-level security or an Update row filter is in play — in every case we need the true
        // old values from the DB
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
            concurrencyBaseline = await this.TestAndSetClientOldValuesToDBValues(input, clientNewValues, entityObject, userInfo);
          } else {
            // no OldValues, so we can just set the new values from input
            entityObject.SetMany(clientNewValues);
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
        const oldValues: Record<string, unknown> = {};
        // for each item in the oldValues array, add it to the oldValues object, typed like the field
        input.OldValues___?.forEach((item) => {
          const field = entityObject.EntityInfo.Fields.find((f) => f.CodeName === item.Key);
          oldValues[item.Key] = field ? this.ClientOldValueToFieldValue(field, item.Value) : item.Value;
        });

        // 1) load the old values, this will be the initial state of the object
        await entityObject.LoadFromData(oldValues);

        // 2) set the new values from the input, not including the OldValues property
        entityObject.SetMany(clientNewValues);
      }

      // Reconstruct the client-side restore context, if any, on this server
      // entity so the data provider writes the lineage columns on Save().
      this.applyRestoreContext(entityObject, input);

      this.ListenForEntityMessages(entityObject, pubSub, userPayload);

      const saveOptions = new EntitySaveOptions();
      if (Array.isArray(input.OldValues___) && input.OldValues___.length > 0) {
        saveOptions.ConcurrencyCheck = 'enforce';
      }
      if (concurrencyBaseline && Object.keys(concurrencyBaseline).length > 0) {
        saveOptions.ConcurrencyBaseline = concurrencyBaseline;
      }

      if (await entityObject.Save(saveOptions)) {
        // save worked, fire afterevent and return all the data
        await this.AfterUpdate(provider, input); // fire event
        // Cache invalidation is now handled globally by the MJGlobal listener in index.ts

        // MapFieldNamesToCodeNames now handles encryption filtering as well
        // fls-guard: MapFieldNamesToCodeNames drops the fields the caller may not read
        return await this.MapFieldNamesToCodeNames(entityName, entityObject.GetAll(), userInfo);
      } else {
        if (entityObject.LatestResult?.ConcurrencyConflict) {
          await this.persistSaveInconsistencyErrorLog(entityObject, userInfo, {
            Message:
              entityObject.LatestResult.CompleteMessage ??
              'Concurrent modification conflict detected inside save transaction.',
            ConflictingFields: entityObject.LatestResult.ConcurrencyConflict.ConflictingFields,
          });
        }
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
    });
  }
  
  /**
   * Checks whether `oldValues` (`input.OldValues___`) contains every writable in-table field of
   * `entityInfo` (plus primary keys).
   *
   * With the delta-only `Save()` wire protocol, `GraphQLDataProvider.Save()` sends only primary keys
   * and dirty writable fields in `vars.input` and `OldValues___` on normal updates. Hydrating an
   * entity directly from a partial-delta `OldValues___` via `entityObject.LoadFromData(oldValues)`
   * (without first loading the authoritative row via `InnerLoad`) would leave every untouched column
   * `NotLoaded = true` (or `null`), causing `spUpdate` or custom `Validate()` hooks to see incomplete
   * state. Returning `false` for partial deltas ensures {@link MustLoadTruthFromDatabase} routes
   * delta updates through `InnerLoad(cKey)` + {@link TestAndSetClientOldValuesToDBValues}, even on
   * entities with `TrackRecordChanges === false`.
   */
  protected hasCompleteOldValues(
    entityInfo: EntityInfo,
    oldValues?: Array<{ Key: string; Value: unknown }> | null
  ): boolean {
    if (!oldValues || oldValues.length === 0) {
      return false;
    }
    const providedKeys = new Set(oldValues.map((kv) => kv.Key));
    return entityInfo.Fields.every(
      (f) => (!f.IsPrimaryKey && (f.ReadOnly || f.IsVirtual)) || providedKeys.has(f.Name) || providedKeys.has(f.CodeName)
    );
  }

  /**
   * Whether `UpdateRecord` must hydrate the entity from the DATABASE rather than from the
   * client's `OldValues___`.
   *
   * The `OldValues___` path exists as an optimization when a client supplies the complete pre-save
   * record (e.g. `IgnoreDirtyState: true`) and nothing else requires the database's authoritative prior
   * state. Under the delta-only `Save()` wire protocol, normal updates send only primary keys and dirty
   * writable fields in `OldValues___`, so {@link hasCompleteOldValues} returns `false` and forces the
   * database load (`InnerLoad`) so untouched columns retain their stored values.
   *
   * `FieldLevelSecurityApplies` (own flag or an IS-A ancestor's) is the security-critical one, and it is NOT redundant with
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
   * The flag comes after the cheap terms, so the extra load lands only on entities that have the
   * feature switched on, which is almost none of them.
   *
   * `MJ: Record Changes` always loads from the database: its server class allows an update only when
   * Comments is the one dirty field, and "dirty" compared against client-supplied OldValues lets a
   * caller pin forged audit columns as both old and new values. It doesn't track its own changes, so
   * nothing else forces the load.
   *
   * `MJ: Data Context Items` always loads from the database for the same reason: its server class
   * lets only an administrator save an item that holds SQL, and decides that from the item's `Type`
   * and `SQL`. Hydrated from OldValues, a client could leave both out, and the stored procedure would
   * keep the stored SQL item while the rule saw none.
   *
   * `MJ: Conversation Details` always loads for the same reason: its write gate decides from the stored
   * row (who wrote a person's message, its role, the owner's rating), and an OldValues-hydrated entity
   * would let a grantee claim to be a message's author while rewriting it. See
   * {@link ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW}.
   *
   * A caller under an Update row filter (a role's Update RLS filter or an API-key row filter) always
   * loads from the database too (#4919). The save's post-image check skips its query when no column
   * the filter reads is dirty, and dirtiness measured against client OldValues is the caller's to
   * choose: claiming the new value of a filter column as its old value made it clean, so the update
   * moved the row outside the caller's scope without the check ever running. Evaluated last: it
   * builds the filter clause, and only callers with such a filter pay for the load. A missing user
   * (a user-cache miss) also loads: with no user the filter can't be ruled out.
   *
   * An entity guarded by read hooks always loads, so the hooks decide whether the caller may see the record.
   */
  protected MustLoadTruthFromDatabase(
    entityInfo: EntityInfo,
    input: { OldValues___?: Array<{ Key: string; Value: unknown }> },
    hasDeniedReadFields: boolean,
    hasNarrowedAuditPayload: boolean,
    user: UserInfo | undefined
  ): boolean {
    return (
      entityInfo.TrackRecordChanges ||
      IsTenantWriteScoped(entityInfo) ||
      // A tenant-bearing operation outside the HTTP middleware must also use stored truth.
      (!!user?.TenantContext && !CurrentTenantWritePolicy()) ||
      ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW.has(entityInfo.Name.trim().toLowerCase()) ||
      EntityLifecyclePolicyEngine.Instance.RequiresStoredTruthOnUpdate(entityInfo) ||
      !this.hasCompleteOldValues(entityInfo, input.OldValues___) ||
      hasDeniedReadFields ||
      hasNarrowedAuditPayload ||
      entityInfo.FieldLevelSecurityApplies ||
      IsPostRunViewProtectedEntity(entityInfo.Name) ||
      !user ||
      entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Update, '').length > 0
    );
  }

  /**
   * Field-level security gate on the update path's client input.
   *
   * For a caller denied at least one field on the entity, refuses (with a `FieldSecurityError`)
   * any key in the new values or in `OldValues___` that names a field the caller cannot READ, or
   * that names no field at all, with the same message for both (see
   * `AssertClientInputWritableForUser`), so the refusal does not reveal which columns exist.
   *
   * Refused rather than dropped: a field the caller cannot read was absent from every payload the
   * client received, so a value for it can only be fabricated. A well-behaved client never sends
   * one (it omits fields it did not load), so ordinary traffic is unaffected.
   *
   * There is no split by update permission: Read is required for Update, so a user denied read is
   * denied update too.
   *
   * Returns true when the user has a non-empty denied-read set on this entity. The caller must
   * then hydrate the entity from the DATABASE (never from client OldValues), so denied fields hold
   * true values the client input never touches.
   */
  protected AssertClientInputFieldSecurity(
    entityInfo: EntityInfo,
    userInfo: UserInfo,
    input: { OldValues___?: Array<{ Key: string; Value: unknown }> } & Record<string, unknown>,
    clientNewValues: Record<string, unknown>
  ): boolean {
    if (!entityInfo.EffectiveReadFieldSecurityApplies || !userInfo) {
      return false;
    }
    if (entityInfo.GetEffectiveDeniedReadFields(userInfo).size === 0) {
      return false;
    }
    AssertClientInputWritableForUser(entityInfo, clientNewValues, userInfo);
    if (Array.isArray(input.OldValues___)) {
      const oldValueKeys: Record<string, unknown> = {};
      for (const item of input.OldValues___) {
        oldValueKeys[String(item.Key)] = null;
      }
      AssertClientInputWritableForUser(entityInfo, oldValueKeys, userInfo);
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
   * Converts one client-sent old value (always a string on the wire; dates as epoch milliseconds,
   * the GraphQL Timestamp form) to the field's TypeScript type, so it compares equal to the stored
   * value. Both the OldValues comparison and the load-from-OldValues path use it: without it a date
   * old value becomes an Invalid Date and an unchanged date field reads as edited.
   */
  protected ClientOldValueToFieldValue(field: EntityFieldInfo | undefined, raw: unknown): string | number | boolean | Date | null {
    return ClientOldValueToFieldValue(field, raw);
  }

  private findEntityFieldByCodeNameOrName(entityInfo: EntityInfo, key: string): EntityFieldInfo | undefined {
    return FindEntityFieldByCodeNameOrName(entityInfo, key);
  }

  private isFieldOpaqueToClient(field: EntityFieldInfo | undefined): boolean {
    return IsFieldOpaqueToClient(field);
  }

  private withoutEchoedOpaqueValues<TOldVal, TNewVal>(
    entityInfo: EntityInfo,
    clientNewValues: Record<string, TNewVal>,
    clientOldValues: Record<string, TOldVal>,
  ): Record<string, TNewVal> {
    return WithoutEchoedOpaqueValues(entityInfo, clientNewValues, clientOldValues);
  }

  private redactEncryptedConflictValues<TValue>(
    entityInfo: EntityInfo,
    entries: ReadonlyArray<ConflictDiagnosticEntry<TValue>>,
  ): ConflictDiagnosticEntry<TValue | string>[] {
    return RedactEncryptedConflictValues(entityInfo, entries);
  }

  private areEntityFieldValuesDifferent<TLeft, TRight>(
    field: EntityFieldInfo | undefined,
    left: TLeft,
    right: TRight,
    allowTimezoneShiftWarning: boolean,
    fieldKeyForLog?: string
  ): boolean {
    return AreEntityFieldValuesDifferent(field, left, right, allowTimezoneShiftWarning, fieldKeyForLog);
  }

  private datesEqualAtColumnResolution(field: EntityFieldInfo | undefined, left: Date, right: Date): boolean {
    return DatesEqualAtColumnResolution(field, left, right);
  }

  private jsonStringsEquivalent(left: string, right: string): boolean {
    return JsonStringsEquivalent(left, right);
  }

  protected async TestAndSetClientOldValuesToDBValues<
    TOldVal,
    TNewVal,
    TInput extends { OldValues___?: ReadonlyArray<{ Key: string; Value: TOldVal }> | null }
  >(
    input: TInput,
    rawClientNewValues: Record<string, TNewVal>,
    entityObject: BaseEntity,
    contextUser: UserInfo
  ): Promise<Record<string, ReturnType<ResolverBase['ClientOldValueToFieldValue']>>> {
    type ConvertedFieldValue = ReturnType<ResolverBase['ClientOldValueToFieldValue']>;
    const clientOldValues: Record<string, ConvertedFieldValue> = {};
    for (const item of input.OldValues___ ?? []) {
      // Transform string-serialized wire values to match the field's TypeScript type
      const field = this.findEntityFieldByCodeNameOrName(entityObject.EntityInfo, item.Key);
      clientOldValues[item.Key] = this.ClientOldValueToFieldValue(field, item.Value);
    }
    const clientNewValues = this.withoutEchoedOpaqueValues(entityObject.EntityInfo, rawClientNewValues, clientOldValues);

    // fls-guard: compared on the server only, never returned
    const dbValues = entityObject.GetAll();

    const checkResult = DetectFieldConcurrencyConflicts(
      entityObject.EntityInfo,
      clientOldValues,
      clientNewValues,
      dbValues,
    );

    if (checkResult.ConflictingFields.length > 0) {
      const conflictingFields = checkResult.ConflictingFields;
      const shownClientDifferences = checkResult.ClientDifferences;
      const shownDBDifferences = checkResult.DBDifferences;
      const shownOverlap = checkResult.Overlap;
      const msg = {
        Message:
          'Concurrent modification conflict: one or more fields modified by the client were updated in the database since the record was loaded. Save rejected to prevent overwriting concurrent changes.',
        ClientDifferences: shownClientDifferences,
        DBDifferences: shownDBDifferences,
        Overlap: shownOverlap,
      };

      console.warn('Entity save concurrency conflict detected — rejecting conflicting update:', JSON.stringify(msg));
      LogErrorEx({
        message: `Entity save inconsistency detected: ${JSON.stringify(msg)}`,
        severity: 'warning',
        category: 'ResolverBase.TestAndSetClientOldValuesToDBValues',
        metadata: {
          entityName: entityObject.EntityInfo.Name,
          clientDifferences: shownClientDifferences,
          dbDifferences: shownDBDifferences,
          overlap: shownOverlap,
        },
      });

      // Persist SAVE_INCONSISTENCY ErrorLog record on the entity's bound provider before rejecting
      await this.persistSaveInconsistencyErrorLog(entityObject, contextUser, msg);

      throw MarkClientSafeRefusal(new GraphQLError(
        `Concurrent modification conflict on ${entityObject.EntityInfo.Name} for field(s): ${conflictingFields.join(', ')}. Reload the record and retry your changes.`,
        {
          extensions: {
            code: 'CONCURRENT_MODIFICATION_CONFLICT',
            entityName: entityObject.EntityInfo.Name,
            conflictingFields,
          },
        }
      ));
    }

    const fieldsToPreserveFromDB = checkResult.FieldsToPreserveFromDB;

    if (fieldsToPreserveFromDB.size > 0) {
      const mergedValues: Record<string, TNewVal> = {};
      for (const key of Object.keys(clientNewValues)) {
        if (!fieldsToPreserveFromDB.has(key)) {
          mergedValues[key] = clientNewValues[key];
        }
      }
      entityObject.SetMany(mergedValues);
    } else {
      entityObject.SetMany(clientNewValues);
    }

    const clientModifiedBaseline: Record<string, ConvertedFieldValue> = {};
    for (const diff of checkResult.ClientDifferences) {
      clientModifiedBaseline[diff.FieldName] = clientOldValues[diff.FieldName];
    }
    return clientModifiedBaseline;
  }

  protected async persistSaveInconsistencyErrorLog(
    entityObject: BaseEntity,
    contextUser: UserInfo | undefined,
    diagnosticPayload: Record<string, unknown>,
  ): Promise<void> {
    try {
      const hasEntityObjectFactory = (
        p: object | null | undefined
      ): p is Pick<IMetadataProvider, 'GetEntityObject'> => Boolean(p && 'GetEntityObject' in p);
      const providerCandidate = entityObject.ProviderToUse;
      if (hasEntityObjectFactory(providerCandidate)) {
        const errorLogEntity = await providerCandidate.GetEntityObject<MJErrorLogEntity>('MJ: Error Logs', contextUser);
        // Code is NCHAR(20); a longer value is rejected at the database
        errorLogEntity.Code = 'SAVE_INCONSISTENCY';
        errorLogEntity.Message = `Entity save inconsistency detected for ${entityObject.EntityInfo.Name}: ${JSON.stringify(diagnosticPayload)}`;
        errorLogEntity.Status = 'Warning';
        errorLogEntity.Category = 'Entity Save';
        errorLogEntity.CreatedBy = contextUser?.Email || contextUser?.Name || '';

        const saveResult = await errorLogEntity.Save();
        if (!saveResult) {
          console.error(
            `Failed to save ErrorLog record for ${entityObject.EntityInfo.Name}: ${errorLogEntity.LatestResult?.CompleteMessage}`
          );
        }
      }
    } catch (errorLogError) {
      console.error('Error creating ErrorLog record:', errorLogError);
    }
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
    return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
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
      // projected for the caller in case the object holds a column they may not read.
      // fls-guard: projected by ProjectEntityValuesForUser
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
    });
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
