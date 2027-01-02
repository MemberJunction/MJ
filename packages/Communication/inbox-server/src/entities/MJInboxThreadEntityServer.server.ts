import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  LogError,
  RunView,
  ValidationErrorInfo,
  ValidationErrorType,
  WellKnownUserSource,
  type EntityDeleteOptions,
  type EntitySaveOptions,
  type IEntityDataProvider,
  type IMetadataProvider,
  type ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJInboxThreadEntity, type MJInboxAccountEntity } from '@memberjunction/core-entities';
import { IsInboxServerWriteAuthorized, RunInInboxServerWriteScope } from './inbox-server-scope.js';
import {
  EnforceAgentInboxDirectLoad,
  EnforceAgentInboxDirectWrite,
} from './inbox-agent-binding-entity-guard.js';
import { EnforceInboxZeroBypassDirectLoad } from '@memberjunction/core-entities-server';
import {
  IsInboxNoCachePolicy,
  ResolveAccountEffectiveCachePolicy,
  type InboxCachePolicy,
} from '../registries/base-channel-provider.js';
import {
  ExtractIndexedContentItemIdsFromMetadata,
  ExtractIndexedVectorGenerationsFromMetadata,
  ExtractIndexedVectorIdsFromMetadata,
  ExtractPendingDeletionVectorIdsFromMetadata,
  ExtractVectorDatabaseByVectorIdFromMetadata,
  ReplaceAttachmentVectorIds,
  CanonicalInboxAttachmentId,
  GetInboxSemanticVectorService,
  ResolveVerifiedInboxCachePoliciesForIndexing,
  type InboxVectorDatabaseRef,
} from '../search/inbox-semantic-search.js';

/**
 * Identity and routing fields on `MJ: Inbox Threads` that direct client or agent CRUD
 * may NEVER modify once a thread has been created. Only `InboxService` and
 * `BaseInboxChannelProvider` running inside {@link INBOX_INTERNAL_WRITE_OPERATION_KEY}
 * (or the verified System user) may modify these (e.g. reconciling placeholder
 * `local-thr-*` / `graph-sent-*` thread IDs after outbound dispatch or sync).
 */
async function withSharedThreadVectorLifecycleLock<T>(
  provider: IMetadataProvider | null | undefined,
  threadId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockKey = (threadId ?? '').trim().toLowerCase();
  if (!lockKey) return fn();
  const lockSym = Symbol.for('mj.inbox.threadVectorLifecycleLocks');
  const getMap = (host: unknown): Map<string, Promise<unknown>> | null => {
    if (!host || (typeof host !== 'object' && typeof host !== 'function')) return null;
    const rec = host as Record<symbol, unknown>;
    let m = rec[lockSym] as Map<string, Promise<unknown>> | undefined;
    if (!(m instanceof Map)) {
      m = new Map<string, Promise<unknown>>();
      try {
        rec[lockSym] = m;
      } catch {
        return null;
      }
    }
    return m;
  };
  const maps: Map<string, Promise<unknown>>[] = [];
  const gMap = getMap(globalThis);
  if (gMap) maps.push(gMap);
  const pMap = getMap(provider);
  if (pMap && pMap !== gMap) maps.push(pMap);

  const acquire = async (map: Map<string, Promise<unknown>>): Promise<() => void> => {
    const prior = map.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prior.then(() => gate, () => gate);
    map.set(lockKey, chained);
    await prior.catch(() => undefined);
    return () => {
      release();
      if (map.get(lockKey) === chained) {
        map.delete(lockKey);
      }
    };
  };

  const releases: Array<() => void> = [];
  try {
    for (const m of maps) releases.push(await acquire(m));
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) releases[i]!();
  }
}

const IMMUTABLE_IDENTITY_FIELDS: ReadonlyArray<'ProviderThreadID' | 'AccountID' | 'OwnerUserID'> = [
  'ProviderThreadID',
  'AccountID',
  'OwnerUserID',
];

/**
 * Server-side `MJ: Inbox Threads` entity subclass preventing direct client or agent CRUD
 * (for example via prompt-injected `Update Record` calls) from rewriting `ProviderThreadID`,
 * `AccountID`, or `OwnerUserID` to redirect an approved or queued reply/RSVP onto another
 * calendar event, Slack channel, Teams chat, or account.
 */
@RegisterClass(BaseEntity, 'MJ: Inbox Threads')
export class MJInboxThreadEntityServer extends MJInboxThreadEntity {
  public override async Load(
    ID: string,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Inbox Threads' has single primary key ID
    return this.InnerLoad(key, EntityRelationshipsToLoad);
  }

  public override async InnerLoad(
    compositeKey: CompositeKey,
    EntityRelationshipsToLoad?: string[],
  ): Promise<boolean> {
    return EnforceAgentInboxDirectLoad(this, 'MJ: Inbox Threads', () =>
      EnforceInboxZeroBypassDirectLoad(this, 'MJ: Inbox Threads', () =>
        super.InnerLoad(compositeKey, EntityRelationshipsToLoad),
      ),
    );
  }

  public override Validate(): ValidationResult {
    const result = super.Validate();
    const violation = this.checkThreadIntegrity();
    if (violation) {
      result.Errors.push(violation);
      result.Success = false;
    }
    return result;
  }

  public override async Save(options?: EntitySaveOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Threads');
    const violation = this.checkThreadIntegrity();
    if (violation) {
      this.recordRefusal(this.IsSaved ? 'update' : 'create', violation.Message);
      return false;
    }
    const isAuthorized = IsInboxServerWriteAuthorized('MJ: Inbox Threads', this.ContextCurrentUser);
    if (!this.IsSaved && !isAuthorized) {
      const targetViolation = await this.checkCreateTargetIntegrity();
      if (targetViolation) {
        this.recordRefusal('create', targetViolation.Message);
        return false;
      }
    }
    const deletionField = this.GetFieldByName('DeletionState');
    const prevDeletionState =
      this.IsSaved && typeof deletionField?.OldValue === 'string'
        ? deletionField.OldValue
        : null;
    const nextDeletionState = this.DeletionState;
    const becameSoftDeleted =
      this.IsSaved &&
      prevDeletionState === 'Active' &&
      nextDeletionState != null &&
      nextDeletionState !== 'Active';
    const becameRestored =
      this.IsSaved &&
      prevDeletionState != null &&
      prevDeletionState !== 'Active' &&
      nextDeletionState === 'Active';

    // R3-C1: Capture durable vector inventory + reconcile monotonic generation clock with persisted
    // durable generations BEFORE saving soft-delete so cold workers NEVER lag behind persisted generations!
    const captured =
      becameSoftDeleted && this.ID
        ? await this.loadDurableThreadCleanupInventory(this.ID)
        : {
            MessageIDs: [],
            VectorIDs: [],
            ContentItemIDs: [],
            ContentItemIDsByMessage: {} as Record<string, string[]>,
            VectorDatabaseByVectorId: {} as Record<string, InboxVectorDatabaseRef>,
            MaxGeneration: 0,
            Success: true,
          };
    const softDeleteCaptureGen = becameSoftDeleted
      ? Math.max(
          GetInboxSemanticVectorService().ObserveDurableGeneration(captured.MaxGeneration),
          captured.MaxGeneration,
        )
      : 0;

    const saved = await super.Save(options);
    const provider = this.ProviderToUse as unknown as IMetadataProvider | null;
    if (saved && becameSoftDeleted && this.ID) {
      // R3-C1: Serialize soft-delete metadata inventory transition + cleanup against concurrent restore on the same thread
      // so a paused soft-delete metadata Save() can NEVER overwrite a concurrent restore's newly published indexedVectorIds!
      await withSharedThreadVectorLifecycleLock(provider, this.ID, async () => {
        // R3-C1: Reconcile durable inventory AFTER soft-delete commits (while thread remains soft-deleted)
        // so any restored vector published between pre-save capture and super.Save() is captured and cleaned up!
        let effectiveMsgIds = [...captured.MessageIDs];
        let effectiveVecIds = [...captured.VectorIDs];
        let effectiveContentIds = [...captured.ContentItemIDs];
        const effectiveContentByMsg: Record<string, string[]> = { ...captured.ContentItemIDsByMessage };
        const effectiveVdbByVid: Record<string, InboxVectorDatabaseRef> = { ...captured.VectorDatabaseByVectorId };
        let effectiveCaptureGen = softDeleteCaptureGen;
        if (await this.isThreadStillSoftDeleted(this.ID, provider)) {
          const postCommitCaptured = await this.loadDurableThreadCleanupInventory(this.ID);
          if (postCommitCaptured.Success && (await this.isThreadStillSoftDeleted(this.ID, provider))) {
            effectiveMsgIds = Array.from(new Set([...effectiveMsgIds, ...postCommitCaptured.MessageIDs]));
            effectiveVecIds = Array.from(new Set([...effectiveVecIds, ...postCommitCaptured.VectorIDs]));
            effectiveContentIds = Array.from(new Set([...effectiveContentIds, ...postCommitCaptured.ContentItemIDs]));
            for (const [midKey, cids] of Object.entries(postCommitCaptured.ContentItemIDsByMessage)) {
              effectiveContentByMsg[midKey] = Array.from(new Set([...(effectiveContentByMsg[midKey] ?? []), ...cids]));
            }
            for (const [vidKey, ref] of Object.entries(postCommitCaptured.VectorDatabaseByVectorId)) {
              effectiveVdbByVid[vidKey] = ref;
            }
            if (postCommitCaptured.MaxGeneration > effectiveCaptureGen) {
              effectiveCaptureGen = Math.max(
                GetInboxSemanticVectorService().ObserveDurableGeneration(postCommitCaptured.MaxGeneration),
                postCommitCaptured.MaxGeneration,
              );
            }
          }
        }
        const capturedVidSet = new Set(effectiveVecIds.map((v) => v.trim().toLowerCase()).filter(Boolean));
        const stillSoftDeleted = await this.moveThreadMessagesToPendingDeletionInventory(
          effectiveMsgIds,
          provider,
          this.ID,
          capturedVidSet,
          effectiveCaptureGen,
        );
        if (stillSoftDeleted && (await this.isThreadStillSoftDeleted(this.ID, provider))) {
          try {
            const semSvc = GetInboxSemanticVectorService();
            if (semSvc.IsConfigured || effectiveVecIds.length > 0 || effectiveContentIds.length > 0) {
              const cleanup = await semSvc.DeleteThreadVectors(
                this.ID,
                effectiveMsgIds,
                this.OwnerUserID,
                effectiveVecIds,
                {
                  Provider: provider,
                  User: this.ContextCurrentUser,
                  AccountID: this.AccountID,
                  ContentItemIDs: effectiveContentIds,
                  ContentItemIDsByMessage: effectiveContentByMsg,
                  DeletionKind: 'SoftDelete',
                  VectorDatabaseByVectorId: effectiveVdbByVid,
                  StrictCapturedVectorIDsOnly: effectiveVecIds.length > 0,
                  CapturedAtGeneration: effectiveCaptureGen,
                },
              );
              if (!cleanup.Success) {
                LogError(`MJInboxThreadEntityServer.Save (soft-delete): vector cleanup failed for thread '${this.ID}': ${cleanup.ErrorMessage}`);
              }
            }
          } catch (err) {
            LogError(
              `MJInboxThreadEntityServer.Save (soft-delete): vector cleanup threw for thread '${this.ID}': ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      });
    } else if (saved && becameRestored && this.ID) {
      // R3-C1: Serialize restore re-indexing with soft-delete cleanup on the same thread!
      await withSharedThreadVectorLifecycleLock(provider, this.ID, async () => {
        await this.reindexRestoredThreadMessages(this.ID, provider);
      });
    }
    return saved;
  }

  public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
    await EnforceAgentInboxDirectWrite(this, 'MJ: Inbox Threads');
    const legalHoldField =
      typeof this.GetFieldByName === 'function' ? this.GetFieldByName('LegalHold') : undefined;
    const isUnderLegalHold = Boolean(this.LegalHold || legalHoldField?.OldValue === true);
    if (isUnderLegalHold) {
      this.recordRefusal('delete', 'Cannot delete an Inbox thread while LegalHold is active.');
      return false;
    }
    const threadId = this.ID;
    const ownerUserId = this.OwnerUserID;
    // Capture ALL durable MessageIDs, attachment segment VectorIDs, and ContentItemIDs BEFORE delete (R1-H17, R2-H7).
    const captured = threadId
      ? await this.loadDurableThreadCleanupInventory(threadId)
      : {
          MessageIDs: [],
          VectorIDs: [],
          ContentItemIDs: [],
          ContentItemIDsByMessage: {} as Record<string, string[]>,
          VectorDatabaseByVectorId: {} as Record<string, InboxVectorDatabaseRef>,
          MaxGeneration: 0,
          Success: true,
        };
    if (threadId && !captured.Success) {
      this.recordRefusal(
        'delete',
        `Refusing irreversible thread deletion because durable semantic cleanup inventory lookup failed: ${captured.ErrorMessage ?? 'unknown error'}`,
      );
      return false;
    }
    const accountId = this.AccountID;
    const deleted = await super.Delete(options);
    if (deleted && threadId) {
      try {
        const semSvc = GetInboxSemanticVectorService();
        if (semSvc.IsConfigured || captured.VectorIDs.length > 0 || captured.ContentItemIDs.length > 0) {
          const cleanup = await semSvc.DeleteThreadVectors(
            threadId,
            captured.MessageIDs,
            ownerUserId,
            captured.VectorIDs,
            {
              Provider: this.ProviderToUse as unknown as IMetadataProvider | null,
              User: this.ContextCurrentUser,
              AccountID: accountId,
              ContentItemIDs: captured.ContentItemIDs,
              ContentItemIDsByMessage: captured.ContentItemIDsByMessage,
              DeletionKind: 'HardDelete',
              VectorDatabaseByVectorId: captured.VectorDatabaseByVectorId,
            },
          );
          if (!cleanup.Success) {
            LogError(`MJInboxThreadEntityServer.Delete: vector cleanup failed for thread '${threadId}': ${cleanup.ErrorMessage}`);
          }
        }
      } catch (err) {
        LogError(
          `MJInboxThreadEntityServer.Delete: self-contained vector cleanup failed for thread '${threadId}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return deleted;
  }

  private async loadDurableThreadCleanupInventory(threadId: string): Promise<{
    MessageIDs: string[];
    VectorIDs: string[];
    ContentItemIDs: string[];
    ContentItemIDsByMessage: Record<string, string[]>;
    VectorDatabaseByVectorId: Record<string, InboxVectorDatabaseRef>;
    MaxGeneration: number;
    Success: boolean;
    ErrorMessage?: string;
  }> {
    const provider = this.ProviderToUse as unknown as IMetadataProvider | null;
    if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName('MJ: Inbox Messages')) {
      return {
        MessageIDs: [],
        VectorIDs: [],
        ContentItemIDs: [],
        ContentItemIDsByMessage: {},
        VectorDatabaseByVectorId: {},
        MaxGeneration: 0,
        Success: true,
      };
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string; MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
          Fields: ['ID', 'MetadataJSON'],
          ResultType: 'simple',
        },
        this.ContextCurrentUser,
      );
      if (res.Success && Array.isArray(res.Results)) {
        const messageIds: string[] = [];
        const vectorIds: string[] = [];
        const contentItemIds: string[] = [];
        const contentItemIdsByMessage: Record<string, string[]> = {};
        const vectorDbByVid: Record<string, InboxVectorDatabaseRef> = {};
        let maxGeneration = 0;
        for (const r of res.Results) {
          if (!r.ID) continue;
          messageIds.push(r.ID);
          const vids = [
            ...ExtractIndexedVectorIdsFromMetadata(r.MetadataJSON),
            ...ExtractPendingDeletionVectorIdsFromMetadata(r.MetadataJSON),
          ];
          vectorIds.push(...vids);
          const genMap = ExtractIndexedVectorGenerationsFromMetadata(r.MetadataJSON);
          for (const g of Object.values(genMap)) {
            if (typeof g === 'number' && Number.isFinite(g) && g > maxGeneration) {
              maxGeneration = g;
            }
          }
          const vdbMap = ExtractVectorDatabaseByVectorIdFromMetadata(r.MetadataJSON);
          for (const [vid, ref] of Object.entries(vdbMap)) {
            vectorDbByVid[vid] = ref;
          }
          const cids = ExtractIndexedContentItemIdsFromMetadata(r.MetadataJSON);
          if (cids.length > 0) {
            contentItemIds.push(...cids);
            contentItemIdsByMessage[r.ID.trim().toLowerCase()] = cids;
          }
        }
        return {
          MessageIDs: messageIds,
          VectorIDs: Array.from(new Set(vectorIds)),
          ContentItemIDs: Array.from(new Set(contentItemIds)),
          ContentItemIDsByMessage: contentItemIdsByMessage,
          VectorDatabaseByVectorId: vectorDbByVid,
          MaxGeneration: maxGeneration,
          Success: true,
        };
      }
      return {
        MessageIDs: [],
        VectorIDs: [],
        ContentItemIDs: [],
        ContentItemIDsByMessage: {},
        VectorDatabaseByVectorId: {},
        MaxGeneration: 0,
        Success: false,
        ErrorMessage: res.ErrorMessage || `Failed querying durable messages for thread '${threadId}'.`,
      };
    } catch (err) {
      return {
        MessageIDs: [],
        VectorIDs: [],
        ContentItemIDs: [],
        ContentItemIDsByMessage: {},
        VectorDatabaseByVectorId: {},
        MaxGeneration: 0,
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Re-verifies authoritative persisted thread DeletionState so a stale soft-delete cleanup
   * aborts immediately when a concurrent restore has returned the thread to Active (R3-C1).
   */
  private async isThreadStillSoftDeleted(
    threadId: string,
    provider: IMetadataProvider | null,
  ): Promise<boolean> {
    if (!provider || !this.ContextCurrentUser || !provider.EntityByName('MJ: Inbox Threads')) {
      return true;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string; DeletionState?: string | null }>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
          Fields: ['ID', 'DeletionState'],
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        this.ContextCurrentUser,
      );
      if (!res.Success) {
        return false;
      }
      if (!Array.isArray(res.Results) || res.Results.length === 0) {
        return true;
      }
      return res.Results[0]!.DeletionState !== 'Active';
    } catch {
      return false;
    }
  }

  private async moveThreadMessagesToPendingDeletionInventory(
    messageIds: ReadonlyArray<string>,
    provider: IMetadataProvider | null,
    threadId: string,
    capturedVidSet: ReadonlySet<string>,
    captureGen: number,
  ): Promise<boolean> {
    if (!provider || !this.ContextCurrentUser || messageIds.length === 0 || !provider.EntityByName('MJ: Inbox Messages')) {
      return true;
    }
    for (const mid of messageIds) {
      if (!(await this.isThreadStillSoftDeleted(threadId, provider))) {
        return false;
      }
      try {
        const msgEnt = await provider.GetEntityObject<import('@memberjunction/core-entities').MJInboxMessageEntity>(
          'MJ: Inbox Messages',
          this.ContextCurrentUser,
        );
        if (!(await msgEnt.Load(mid))) continue;
        // Re-check AFTER async Load() so a restore that ran while loading cannot have its restored active inventory clobbered (R3-C1)!
        if (!(await this.isThreadStillSoftDeleted(threadId, provider))) {
          return false;
        }
        let obj: Record<string, unknown> = {};
        try {
          const parsed = msgEnt.MetadataJSON ? JSON.parse(msgEnt.MetadataJSON) : null;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
        } catch {
          obj = {};
        }
        const activeVids = ExtractIndexedVectorIdsFromMetadata(msgEnt.MetadataJSON);
        const existingPending = ExtractPendingDeletionVectorIdsFromMetadata(msgEnt.MetadataJSON);
        const gensByVid = ExtractIndexedVectorGenerationsFromMetadata(msgEnt.MetadataJSON);
        if (activeVids.length === 0) continue;
        // Move ONLY vectors captured before soft-delete (never newly restored versions published after captureGen, R3-C1)!
        const toMove: string[] = [];
        const keepActive: string[] = [];
        for (const v of activeVids) {
          const vLow = v.trim().toLowerCase();
          const vGen = gensByVid[vLow] ?? 0;
          const isCaptured = capturedVidSet.size > 0 ? capturedVidSet.has(vLow) : vGen <= captureGen;
          if (isCaptured && vGen <= captureGen) {
            toMove.push(vLow);
          } else {
            keepActive.push(vLow);
          }
        }
        if (toMove.length === 0) continue;
        const priorMetaSnapshot = msgEnt.MetadataJSON ?? null;
        obj['pendingDeletionVectorIds'] = Array.from(new Set([...existingPending, ...toMove]));
        obj['indexedVectorIds'] = keepActive;
        const nextMetaJson = JSON.stringify(obj);

        // R3-C1: Enforce soft-deleted thread state AND optimistic MetadataJSON CAS at the SQL persistence boundary
        // whenever ExecuteSQL is available so an independent worker restoring the thread can NEVER be overwritten!
        const sqlProv = provider as unknown as {
          ExecuteSQL?: (sql: string, params?: unknown, options?: unknown, ctxUser?: unknown) => Promise<unknown>;
          PlatformKey?: string;
        };
        if (typeof sqlProv.ExecuteSQL === 'function') {
          const msgEntityInfo = provider.EntityByName('MJ: Inbox Messages');
          const thrEntityInfo = provider.EntityByName('MJ: Inbox Threads');
          const msgSchema = msgEntityInfo?.SchemaName?.trim() || '__mj';
          const msgTable = msgEntityInfo?.BaseTable?.trim() || 'InboxMessage';
          const thrSchema = thrEntityInfo?.SchemaName?.trim() || '__mj';
          const thrTable = thrEntityInfo?.BaseTable?.trim() || 'InboxThread';
          const safeMid = EscapeSQLString(mid);
          const safeTid = EscapeSQLString(threadId);
          const safeNextMeta = EscapeSQLString(nextMetaJson);
          const isPg = (sqlProv.PlatformKey ?? '').toLowerCase() === 'postgresql';
          const priorMetaPred =
            priorMetaSnapshot === null
              ? isPg
                ? `"MetadataJSON" IS NULL`
                : `[MetadataJSON] IS NULL`
              : isPg
                ? `"MetadataJSON" = '${EscapeSQLString(priorMetaSnapshot)}'`
                : `[MetadataJSON] = N'${EscapeSQLString(priorMetaSnapshot)}'`;
          const condSql = isPg
            ? `UPDATE "${msgSchema}"."${msgTable}" SET "MetadataJSON" = '${safeNextMeta}' WHERE "ID" = '${safeMid}' AND ${priorMetaPred} AND EXISTS (SELECT 1 FROM "${thrSchema}"."${thrTable}" WHERE "ID" = '${safeTid}' AND "DeletionState" <> 'Active') RETURNING "ID"`
            : `UPDATE [${msgSchema}].[${msgTable}] SET [MetadataJSON] = N'${safeNextMeta}' WHERE [ID] = '${safeMid}' AND ${priorMetaPred} AND EXISTS (SELECT 1 FROM [${thrSchema}].[${thrTable}] WHERE [ID] = '${safeTid}' AND [DeletionState] <> 'Active'); SELECT @@ROWCOUNT AS [UpdatedCount];`;
          const condRes = await sqlProv.ExecuteSQL(condSql, undefined, undefined, this.ContextCurrentUser);
          const resultRows = Array.isArray(condRes)
            ? condRes
            : condRes && typeof condRes === 'object'
              ? Array.isArray((condRes as Record<string, unknown>)['rows'])
                ? ((condRes as Record<string, unknown>)['rows'] as unknown[])
                : Array.isArray((condRes as Record<string, unknown>)['recordset'])
                  ? ((condRes as Record<string, unknown>)['recordset'] as unknown[])
                  : []
              : [];
          const updatedCount = isPg
            ? resultRows.length
            : Number((resultRows[0] as Record<string, unknown> | undefined)?.['UpdatedCount'] ?? 0);
          if (updatedCount === 0) {
            if (!(await this.isThreadStillSoftDeleted(threadId, provider))) {
              return false;
            }
            LogError(`MJInboxThreadEntityServer: optimistic MetadataJSON CAS matched 0 rows for message '${mid}' (concurrent write detected, R3-C1)`);
          }
          continue;
        }

        msgEnt.MetadataJSON = nextMetaJson;
        const saved = await RunInInboxServerWriteScope(this.ContextCurrentUser.ID, ['MJ: Inbox Messages'], () => msgEnt.Save());
        if (!saved) {
          LogError(`MJInboxThreadEntityServer: failed moving message '${mid}' vectors to pendingDeletionVectorIds`);
        }
      } catch {
        // Best-effort metadata inventory transition; DeletionState on thread remains authoritative.
      }
    }
    return true;
  }

  private async reindexRestoredThreadMessages(
    threadId: string,
    provider: IMetadataProvider | null,
  ): Promise<void> {
    if (!provider || !this.ContextCurrentUser || !provider.EntityByName('MJ: Inbox Messages')) {
      return;
    }
    try {
      const semSvc = GetInboxSemanticVectorService();
      await semSvc.EnsureAutoConfigured(provider, this.ContextCurrentUser);
      if (!semSvc.IsConfigured) return;
      const effectiveCachePolicy: InboxCachePolicy = await ResolveAccountEffectiveCachePolicy(
        provider,
        this.ContextCurrentUser,
        this.AccountID,
      );
      if (IsInboxNoCachePolicy(effectiveCachePolicy)) {
        return;
      }
      const verifiedPolicyScope = await ResolveVerifiedInboxCachePoliciesForIndexing(
        provider,
        this.ContextCurrentUser,
        [this.AccountID],
      );
      const rv = RunView.FromMetadataProvider(provider);
      let isOrgShared = false;
      if (this.AccountID && provider.EntityByName('MJ: Inbox Accounts')) {
        const acctRes = await rv.RunView<{ AccountScope?: string }>(
          {
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: `ID = '${EscapeSQLString(this.AccountID)}'`,
            Fields: ['AccountScope'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          this.ContextCurrentUser,
        );
        if (acctRes.Success && acctRes.Results?.[0]?.AccountScope === 'Org Shared') {
          isOrgShared = true;
        }
      }
      const res = await rv.RunView<{
        ID: string;
        ThreadID: string;
        AccountID: string;
        OwnerUserID: string;
        Subject?: string | null;
        BodyPlainText?: string | null;
        ReceivedAt?: Date | string | null;
        SentAt?: Date | string | null;
        IsDraft?: boolean;
        MetadataJSON?: string | null;
      }>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}' AND IsDraft = 0`,
          Fields: [
            'ID',
            'ThreadID',
            'AccountID',
            'OwnerUserID',
            'Subject',
            'BodyPlainText',
            'ReceivedAt',
            'SentAt',
            'IsDraft',
            'MetadataJSON',
          ],
          ResultType: 'simple',
        },
        this.ContextCurrentUser,
      );
      if (!res.Success || !Array.isArray(res.Results)) return;
      for (const m of res.Results) {
        const effectiveOwner = isOrgShared ? '' : m.OwnerUserID;
        const priorVectorIds = new Set<string>([
          ...ExtractIndexedVectorIdsFromMetadata(m.MetadataJSON),
          ...ExtractPendingDeletionVectorIdsFromMetadata(m.MetadataJSON),
        ]);
        const priorVectorDbByVid = ExtractVectorDatabaseByVectorIdFromMetadata(m.MetadataJSON);
        // R2-H6: Rebuild active inventory STRICTLY from newly succeeded message/attachment indexing;
        // never copy obsolete priorVectorIds back into active indexedVectorIds when attachment restore throws!
        let durableVectorIds = new Set<string>();
        const durableContentItemIds = new Set<string>(ExtractIndexedContentItemIdsFromMetadata(m.MetadataJSON));
        const indexGenByVid: Record<string, number> = {};
        const nextVectorDbByVid: Record<string, InboxVectorDatabaseRef> = {};
        const newlyCreatedVectorIds: string[] = [];
        const supersededVectorIds = new Set<string>();
        const msgRes = await semSvc.IndexMessage(
          provider,
          this.ContextCurrentUser,
          {
            ...m,
            OwnerUserID: effectiveOwner,
          },
          { CachePolicy: effectiveCachePolicy, VerifiedPolicyScope: verifiedPolicyScope },
        );
        for (const vid of msgRes.VectorIDs ?? (msgRes.VectorID ? [msgRes.VectorID] : [])) {
          const vLower = vid.trim().toLowerCase();
          durableVectorIds.add(vLower);
          newlyCreatedVectorIds.push(vLower);
          if (msgRes.Generation) indexGenByVid[vLower] = msgRes.Generation;
          if (msgRes.VectorDatabaseID || msgRes.VectorDatabaseClassKey || msgRes.IndexName) {
            nextVectorDbByVid[vLower] = {
              VectorDatabaseID: msgRes.VectorDatabaseID ?? null,
              ClassKey: msgRes.VectorDatabaseClassKey ?? null,
              ...(msgRes.IndexName ? { IndexName: msgRes.IndexName } : {}),
            };
          }
        }
        // Re-index all message attachments on thread restore, REPLACING per-attachment segment inventory
        // so shorter restored attachments purge obsolete trailing segments (R2-H6, R2-H7).
        if (m.MetadataJSON && m.MetadataJSON.trim()) {
          let rawAttachments: unknown[] = [];
          try {
            const parsed = JSON.parse(m.MetadataJSON) as Record<string, unknown>;
            if (Array.isArray(parsed['attachments'])) {
              rawAttachments = parsed['attachments'] as unknown[];
            }
          } catch {
            rawAttachments = [];
          }
          // Collect all known attachment IDs up front for legacy ID disambiguation (R6-H1).
          const knownAttachmentIds = new Set<string>();
          for (let i = 0; i < rawAttachments.length; i++) {
            const rawAtt = rawAttachments[i];
            if (!rawAtt || typeof rawAtt !== 'object' || Array.isArray(rawAtt)) continue;
            knownAttachmentIds.add(CanonicalInboxAttachmentId(rawAtt as Record<string, unknown>, i));
          }
          for (let i = 0; i < rawAttachments.length; i++) {
            const rawAtt = rawAttachments[i];
            if (!rawAtt || typeof rawAtt !== 'object' || Array.isArray(rawAtt)) continue;
            const a = rawAtt as Record<string, unknown>;
            const extractedText =
              typeof a['extractedText'] === 'string'
                ? a['extractedText'].trim()
                : typeof a['ExtractedText'] === 'string'
                  ? a['ExtractedText'].trim()
                  : typeof a['text'] === 'string'
                    ? a['text'].trim()
                    : '';
            if (!extractedText) continue;
            const attId = CanonicalInboxAttachmentId(a, i);
            const fileName =
              (typeof a['fileName'] === 'string' && a['fileName'].trim()) ||
              (typeof a['name'] === 'string' && a['name'].trim()) ||
              `attachment-${i + 1}.txt`;
            const mimeType =
              (typeof a['mimeType'] === 'string' && a['mimeType'].trim()) ||
              (typeof a['contentType'] === 'string' && a['contentType'].trim()) ||
              'text/plain';
            // R2-H6: Isolate each attachment restoration so one failure never aborts restoring subsequent attachments!
            try {
              const attRes = await semSvc.IndexAttachment(provider, this.ContextCurrentUser, {
                AttachmentID: attId,
                MessageID: m.ID,
                ThreadID: m.ThreadID,
                AccountID: m.AccountID,
                OwnerUserID: effectiveOwner,
                FileName: fileName,
                MimeType: mimeType,
                ExtractedText: extractedText,
                CachePolicy: effectiveCachePolicy,
                VerifiedPolicyScope: verifiedPolicyScope,
                OnContentItemCreated: (cid) => {
                  durableContentItemIds.add(cid);
                },
              });
              const replaced = ReplaceAttachmentVectorIds(
                durableVectorIds,
                m.ID,
                attId,
                attRes.VectorIDs,
                knownAttachmentIds,
              );
              durableVectorIds = replaced.Next;
              for (const oldVid of replaced.Superseded) {
                supersededVectorIds.add(oldVid);
                delete indexGenByVid[oldVid];
              }
              for (const vid of attRes.VectorIDs) {
                const vLower = vid.trim().toLowerCase();
                newlyCreatedVectorIds.push(vLower);
                if (attRes.Generation) indexGenByVid[vLower] = attRes.Generation;
                if (attRes.VectorDatabaseID || attRes.VectorDatabaseClassKey || attRes.IndexName) {
                  nextVectorDbByVid[vLower] = {
                    VectorDatabaseID: attRes.VectorDatabaseID ?? null,
                    ClassKey: attRes.VectorDatabaseClassKey ?? null,
                    ...(attRes.IndexName ? { IndexName: attRes.IndexName } : {}),
                  };
                }
              }
              if (attRes.ContentItemID) {
                durableContentItemIds.add(attRes.ContentItemID);
              }
            } catch (attErr) {
              LogError(
                `MJInboxThreadEntityServer: failed restoring attachment '${attId}' on message '${m.ID}': ${attErr instanceof Error ? attErr.message : String(attErr)}`,
              );
            }
          }
        }
        // Any prior vector ID not present in newly rebuilt active durableVectorIds is obsolete/superseded (R3-C1).
        for (const priorVid of priorVectorIds) {
          const pLower = priorVid.trim().toLowerCase();
          if (pLower && !durableVectorIds.has(pLower)) {
            supersededVectorIds.add(pLower);
          }
        }
        // Persist updated vector/content/backing-store inventory FIRST (R2-H6, R7-H2, R8-H1)!
        let inventoryPersisted = false;
        if (durableVectorIds.size > 0 || durableContentItemIds.size > 0 || priorVectorIds.size > 0) {
          try {
            const msgEnt = await provider.GetEntityObject<import('@memberjunction/core-entities').MJInboxMessageEntity>(
              'MJ: Inbox Messages',
              this.ContextCurrentUser,
            );
            if (await msgEnt.Load(m.ID)) {
              let existingObj: Record<string, unknown> = {};
              try {
                const p = msgEnt.MetadataJSON ? JSON.parse(msgEnt.MetadataJSON) : null;
                if (p && typeof p === 'object' && !Array.isArray(p)) existingObj = p as Record<string, unknown>;
              } catch {
                existingObj = {};
              }
              existingObj['indexedVectorIds'] = Array.from(durableVectorIds);
              const unresolvedPrior = Array.from(priorVectorIds).filter(
                (v) => !durableVectorIds.has(v.trim().toLowerCase()),
              );
              if (unresolvedPrior.length > 0) {
                existingObj['pendingDeletionVectorIds'] = unresolvedPrior;
              } else {
                delete existingObj['pendingDeletionVectorIds'];
              }
              if (Object.keys(indexGenByVid).length > 0) {
                existingObj['indexGenerationByVectorId'] = indexGenByVid;
              }
              const persistedVdbByVid: Record<string, InboxVectorDatabaseRef> = { ...nextVectorDbByVid };
              for (const up of unresolvedPrior) {
                const upLow = up.trim().toLowerCase();
                if (priorVectorDbByVid[upLow] && !persistedVdbByVid[upLow]) {
                  persistedVdbByVid[upLow] = priorVectorDbByVid[upLow]!;
                }
              }
              if (Object.keys(persistedVdbByVid).length > 0) {
                existingObj['vectorDatabaseByVectorId'] = persistedVdbByVid;
              }
              if (durableContentItemIds.size > 0) {
                existingObj['indexedContentItemIds'] = Array.from(durableContentItemIds);
              }
              // R3-C1: Enforce active-thread lifecycle condition on restore publication in BOTH directions!
              // If another worker re-soft-deleted this thread while reindexing was in flight, refuse publication
              // so newly created vectors are immediately compensated via OrphanCompensation!
              if (await this.isThreadStillSoftDeleted(threadId, provider)) {
                inventoryPersisted = false;
              } else {
                const nextRestoredMetaJson = JSON.stringify(existingObj);
                const sqlProvRestore = provider as unknown as {
                  ExecuteSQL?: (sql: string, params?: unknown, options?: unknown, ctxUser?: unknown) => Promise<unknown>;
                  PlatformKey?: string;
                };
                if (typeof sqlProvRestore.ExecuteSQL === 'function') {
                  const msgEntityInfo = provider.EntityByName('MJ: Inbox Messages');
                  const thrEntityInfo = provider.EntityByName('MJ: Inbox Threads');
                  const msgSchema = msgEntityInfo?.SchemaName?.trim() || '__mj';
                  const msgTable = msgEntityInfo?.BaseTable?.trim() || 'InboxMessage';
                  const thrSchema = thrEntityInfo?.SchemaName?.trim() || '__mj';
                  const thrTable = thrEntityInfo?.BaseTable?.trim() || 'InboxThread';
                  const safeMid = EscapeSQLString(m.ID);
                  const safeTid = EscapeSQLString(threadId);
                  const safeNextMeta = EscapeSQLString(nextRestoredMetaJson);
                  const isPg = (sqlProvRestore.PlatformKey ?? '').toLowerCase() === 'postgresql';
                  const condRestoreSql = isPg
                    ? `UPDATE "${msgSchema}"."${msgTable}" SET "MetadataJSON" = '${safeNextMeta}' WHERE "ID" = '${safeMid}' AND EXISTS (SELECT 1 FROM "${thrSchema}"."${thrTable}" WHERE "ID" = '${safeTid}' AND "DeletionState" = 'Active') RETURNING "ID"`
                    : `UPDATE [${msgSchema}].[${msgTable}] SET [MetadataJSON] = N'${safeNextMeta}' WHERE [ID] = '${safeMid}' AND EXISTS (SELECT 1 FROM [${thrSchema}].[${thrTable}] WHERE [ID] = '${safeTid}' AND [DeletionState] = 'Active'); SELECT @@ROWCOUNT AS [UpdatedCount];`;
                  const condRestoreRes = await sqlProvRestore.ExecuteSQL(condRestoreSql, undefined, undefined, this.ContextCurrentUser);
                  const restoreRows = Array.isArray(condRestoreRes)
                    ? condRestoreRes
                    : condRestoreRes && typeof condRestoreRes === 'object'
                      ? Array.isArray((condRestoreRes as Record<string, unknown>)['rows'])
                        ? ((condRestoreRes as Record<string, unknown>)['rows'] as unknown[])
                        : Array.isArray((condRestoreRes as Record<string, unknown>)['recordset'])
                          ? ((condRestoreRes as Record<string, unknown>)['recordset'] as unknown[])
                          : []
                      : [];
                  const restoredCount = isPg
                    ? restoreRows.length
                    : Number((restoreRows[0] as Record<string, unknown> | undefined)?.['UpdatedCount'] ?? 0);
                  inventoryPersisted = restoredCount > 0;
                  if (!inventoryPersisted) {
                    LogError(`MJInboxThreadEntityServer: conditional restore publish matched 0 rows for message '${m.ID}' (thread no longer Active, triggering OrphanCompensation, R3-C1)`);
                  }
                } else {
                  msgEnt.MetadataJSON = nextRestoredMetaJson;
                  const invSaved = await RunInInboxServerWriteScope(this.ContextCurrentUser.ID, ['MJ: Inbox Messages'], () => msgEnt.Save());
                  inventoryPersisted = invSaved;
                  if (!invSaved) {
                    LogError(`MJInboxThreadEntityServer: failed persisting restored semantic cleanup inventory on message '${m.ID}': ${msgEnt.LatestResult?.CompleteMessage ?? 'save returned false'}`);
                  }
                }
              }
            }
          } catch (saveErr) {
            LogError(`MJInboxThreadEntityServer: error persisting restored semantic cleanup inventory on message '${m.ID}': ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`);
          }
        } else {
          inventoryPersisted = true;
        }
        // R8-H1: Only delete superseded assets AFTER replacement inventory commits; if inventory failed,
        // immediately compensate newly created unpublished versioned vectors so they are NEVER orphaned!
        if (inventoryPersisted) {
          if (supersededVectorIds.size > 0) {
            await semSvc.DeleteSupersededVectorIds(
              provider,
              this.ContextCurrentUser,
              m.ID,
              m.AccountID,
              Array.from(supersededVectorIds),
              { DeletionKind: 'Superseded', VectorDatabaseByVectorId: priorVectorDbByVid },
            );
          }
        } else if (newlyCreatedVectorIds.length > 0) {
          const compRes = await semSvc.DeleteSupersededVectorIds(
            provider,
            this.ContextCurrentUser,
            m.ID,
            m.AccountID,
            newlyCreatedVectorIds,
            { DeletionKind: 'OrphanCompensation', VectorDatabaseByVectorId: nextVectorDbByVid },
          );
          if (!compRes.Success) {
            LogError(
              `MJInboxThreadEntityServer: OrphanCompensation failed for message '${m.ID}' (queued=${compRes.QueuedForRetry !== false}): ${compRes.ErrorMessage ?? 'unknown error'} (R8-H1)`,
            );
          }
        }
      }
    } catch (err) {
      LogError(
        `MJInboxThreadEntityServer.Save (restore): semantic reindex failed for thread '${threadId}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private checkThreadIntegrity(): ValidationErrorInfo | null {
    const actor = this.ContextCurrentUser;
    if (IsInboxServerWriteAuthorized('MJ: Inbox Threads', actor)) {
      return null;
    }
    const isAdmin = Boolean(actor?.IsOwner);

    if (!this.IsSaved) {
      if (this.OwnerUserID && actor?.ID && !UUIDsEqual(this.OwnerUserID, actor.ID)) {
        return this.failField('OwnerUserID', 'Cannot create an Inbox thread owned by another user.');
      }
      if (!isAdmin && this.LegalHold === true) {
        return this.failField(
          'LegalHold',
          "Field 'LegalHold' on MJ: Inbox Threads is server-controlled and cannot be modified directly.",
        );
      }
      return null;
    }

    if (!isAdmin) {
      const legalHoldField = this.GetFieldByName('LegalHold');
      if (legalHoldField?.Dirty && !valuesEqual(legalHoldField.OldValue, legalHoldField.Value)) {
        return this.failField(
          'LegalHold',
          "Field 'LegalHold' on MJ: Inbox Threads is server-controlled and cannot be modified directly.",
        );
      }
    }

    for (const fieldName of IMMUTABLE_IDENTITY_FIELDS) {
      const field = this.GetFieldByName(fieldName);
      if (!field?.Dirty) {
        continue;
      }
      const unchanged =
        fieldName === 'ProviderThreadID'
          ? valuesEqual(field.OldValue, field.Value)
          : uuidOrValuesEqual(field.OldValue, field.Value);
      if (!unchanged) {
        return this.failField(
          fieldName,
          `Field '${fieldName}' on MJ: Inbox Threads is server-controlled and cannot be modified directly.`,
        );
      }
    }
    return null;
  }

  /**
   * Async target integrity check for direct (outside server write scope) creates on
   * `MJ: Inbox Threads`. Requires the target account to exist, be non-`'Org Shared'`, and
   * have `account.OwnerUserID === actor.ID` (`F-15` / `M4`). Returns a single uniform opaque
   * error so callers cannot probe account UUID existence or `AccountScope`.
   */
  private async checkCreateTargetIntegrity(): Promise<ValidationErrorInfo | null> {
    const opaqueError = 'Target Inbox account is not accessible for direct thread creation.';
    const actor = this.ContextCurrentUser;
    if (!this.AccountID || !actor?.ID) {
      return this.failField('AccountID', opaqueError);
    }
    const provider = this.ProviderToUse;
    if (!isMetadataProvider(provider)) {
      return this.failField('AccountID', opaqueError);
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      return this.failField('AccountID', opaqueError);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const acctRes = await rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'AccountScope' | 'OwnerUserID'>>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'AccountScope', 'OwnerUserID'],
        ExtraFilter: `ID = '${EscapeSQLString(this.AccountID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return this.failField('AccountID', opaqueError);
    }
    const account = acctRes.Results[0];
    if (
      account.AccountScope === 'Org Shared' ||
      !account.OwnerUserID ||
      !UUIDsEqual(account.OwnerUserID, actor.ID)
    ) {
      return this.failField('AccountID', opaqueError);
    }
    return null;
  }

  private failField(fieldName: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo(fieldName, message, null, ValidationErrorType.Failure);
  }

  private recordRefusal(type: 'create' | 'update' | 'delete', message: string): void {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = type;
    result.Message = message;
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    this.RegisterResultHistoryEntry(result);
  }
}

function isMetadataProvider(
  p: IEntityDataProvider | null | undefined,
): p is IEntityDataProvider & IMetadataProvider {
  return Boolean(p && 'EntityByName' in p && typeof p.EntityByName === 'function');
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return false;
}

function uuidOrValuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return UUIDsEqual(a, b);
  }
  return valuesEqual(a, b);
}
