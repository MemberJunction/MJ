import {
  type EntityInfo,
  type IEntityDataProvider,
  type IMetadataProvider,
  LogError,
  Metadata,
  RunInEntityTransaction,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationSuppressionEntity,
  MJCommunicationSuppressionListEntity,
  MJListDetailEntity,
  MJListEntity,
} from '@memberjunction/core-entities';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { BaseSingleton, EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

const INACTIVE_LIST_DETAIL_STATUSES: ReadonlySet<string> = new Set([
  'Disabled',
  'Rejected',
  'Error',
]);

/** Options for {@link SuppressionListService.SyncList}. */
export interface SyncSuppressionListOptions {
  /** Optional multi-provider metadata scope. */
  Provider?: IMetadataProvider;
  /** Optional suppression policy ID required by DB constraints when syncing a `Reason = 'Policy'` list. */
  SuppressionPolicyID?: string | null;
  /** Sync even if the suppression list `Status` is `'Paused'`. Disabled lists are still refused unless forced. */
  Force?: boolean;
  /** Clock override for deterministic testing. */
  Now?: Date;
}

/** Result returned by {@link SuppressionListService.SyncList}. */
export interface SyncSuppressionListResult {
  Success: boolean;
  SuppressionListID: string;
  ListID?: string;
  Skipped?: boolean;
  SkipReason?: string;
  AddedCount: number;
  RevokedCount: number;
  UnchangedCount: number;
  TotalMemberCount: number;
  SyncedAt?: Date;
  Errors: string[];
}

/**
 * Synchronizes `MJ: Lists` members into `MJ: Communication Suppressions` rows strictly scoped
 * by `CommunicationSuppressionListID`.
 *
 * Non-destructive ownership invariant:
 * - Every suppression row created by a sync carries `CommunicationSuppressionListID = list.ID`.
 * - When a member leaves the source `MJ: Lists`, ONLY active suppression rows whose
 *   `CommunicationSuppressionListID` matches that exact suppression list ID are revoked.
 * - Rows with `CommunicationSuppressionListID IS NULL` (manual `Admin Block`, `User Unsubscribe`,
 *   `Hard Bounce`, `Spam Complaint`, `Invalid Address`, policy blocks) and rows owned by any other
 *   suppression list are NEVER modified or revoked.
 */
export class SuppressionListService extends BaseSingleton<SuppressionListService> {
  protected constructor() {
    super();
  }

  public static get Instance(): SuppressionListService {
    return super.getInstance<SuppressionListService>();
  }

  /** Convenience static entry point delegating to {@link SuppressionListService.Instance}. */
  public static SyncList(
    suppressionListID: string,
    contextUser: UserInfo,
    options?: SyncSuppressionListOptions,
  ): Promise<SyncSuppressionListResult> {
    return SuppressionListService.Instance.SyncList(suppressionListID, contextUser, options);
  }

  /**
   * Performs a non-destructive delta sync from the `MJ: Lists` referenced by
   * `MJ: Communication Suppression Lists` (`suppressionListID`) into `MJ: Communication Suppressions`.
   */
  public async SyncList(
    suppressionListID: string,
    contextUser: UserInfo,
    options: SyncSuppressionListOptions = {},
  ): Promise<SyncSuppressionListResult> {
    const md = resolveProvider(options.Provider);
    const rv = RunView.FromMetadataProvider(md);
    const now = options.Now ?? new Date();
    const errors: string[] = [];

    const listConfig = await this.loadSuppressionList(rv, suppressionListID, contextUser);
    if (!listConfig) {
      return {
        Success: false,
        SuppressionListID: suppressionListID,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        TotalMemberCount: 0,
        Errors: [`Communication suppression list '${suppressionListID}' was not found`],
      };
    }

    if (listConfig.Status !== 'Active' && !options.Force) {
      return {
        Success: true,
        SuppressionListID: listConfig.ID,
        ListID: listConfig.ListID,
        Skipped: true,
        SkipReason: `Suppression list '${listConfig.Name}' has Status '${listConfig.Status}'`,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        TotalMemberCount: 0,
        Errors: [],
      };
    }

    const sourceList = await this.loadSourceList(rv, listConfig.ListID, contextUser);
    if (!sourceList) {
      return {
        Success: false,
        SuppressionListID: listConfig.ID,
        ListID: listConfig.ListID,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        TotalMemberCount: 0,
        Errors: [`Source MJ: Lists record '${listConfig.ListID}' was not found`],
      };
    }

    const memberLoad = await this.loadActiveListMemberIds(rv, sourceList.ID, contextUser);
    if (
      typeof memberLoad.TotalRowCount === 'number' &&
      memberLoad.TotalRowCount > memberLoad.LoadedRowCount
    ) {
      return {
        Success: false,
        SuppressionListID: listConfig.ID,
        ListID: listConfig.ListID,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        TotalMemberCount: memberLoad.Members.size,
        Errors: [
          `Aborted suppression sync for list '${listConfig.Name}': partial read of MJ: List Details (${memberLoad.LoadedRowCount} loaded vs TotalRowCount ${memberLoad.TotalRowCount})`,
        ],
      };
    }

    const ownedLoad = await this.loadOwnedActiveSuppressions(rv, listConfig.ID, contextUser);
    if (
      typeof ownedLoad.TotalRowCount === 'number' &&
      ownedLoad.TotalRowCount > ownedLoad.LoadedRowCount
    ) {
      return {
        Success: false,
        SuppressionListID: listConfig.ID,
        ListID: listConfig.ListID,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        TotalMemberCount: memberLoad.Members.size,
        Errors: [
          `Aborted suppression sync for list '${listConfig.Name}': partial read of owned MJ: Communication Suppressions (${ownedLoad.LoadedRowCount} loaded vs TotalRowCount ${ownedLoad.TotalRowCount})`,
        ],
      };
    }

    const sourceEntity = md.Entities?.find((e) => UUIDsEqual(e.ID, sourceList.EntityID));
    const isUuidPk = isSingleUuidPrimaryKey(sourceEntity);
    const activeMembersByKey = new Map<string, string>();
    for (const memberId of memberLoad.Members) {
      const key = normalizeListRecordId(memberId, isUuidPk);
      if (!activeMembersByKey.has(key)) {
        activeMembersByKey.set(key, memberId);
      }
    }
    const ownedActiveRows = ownedLoad.Rows;

    const ownedByRecordKey = new Map<string, MJCommunicationSuppressionEntity[]>();
    for (const row of ownedActiveRows) {
      if (!row.RecordID) continue;
      const key = normalizeListRecordId(row.RecordID, isUuidPk);
      const bucket = ownedByRecordKey.get(key) ?? [];
      bucket.push(row);
      ownedByRecordKey.set(key, bucket);
    }

    let addedCount = 0;
    let unchangedCount = 0;
    for (const [memberKey, memberId] of activeMembersByKey.entries()) {
      if (ownedByRecordKey.has(memberKey)) {
        unchangedCount++;
        continue;
      }
      const created = await this.createOwnedSuppression(
        md,
        listConfig,
        sourceList.EntityID,
        memberId,
        now,
        options.SuppressionPolicyID ?? null,
        contextUser,
      );
      if (created.Success) {
        addedCount++;
      } else if (created.ErrorMessage) {
        errors.push(created.ErrorMessage);
      }
    }

    let revokedCount = 0;
    for (const row of ownedActiveRows) {
      // Defense-in-depth ownership check: never revoke a row not explicitly owned by this list ID.
      if (
        row.CommunicationSuppressionListID === null ||
        !UUIDsEqual(row.CommunicationSuppressionListID, listConfig.ID)
      ) {
        continue;
      }
      if (row.RecordID && activeMembersByKey.has(normalizeListRecordId(row.RecordID, isUuidPk))) {
        continue;
      }
      const revoked = await this.revokeOwnedSuppression(md, row, listConfig, now, contextUser);
      if (revoked.Success) {
        revokedCount++;
      } else if (revoked.ErrorMessage) {
        errors.push(revoked.ErrorMessage);
      }
    }

    listConfig.LastSyncedAt = now;
    if (!(await listConfig.Save())) {
      const msg = listConfig.LatestResult?.CompleteMessage ?? 'Failed to update LastSyncedAt';
      LogError(`SuppressionListService.SyncList: ${msg}`);
      errors.push(msg);
    }

    return {
      Success: errors.length === 0,
      SuppressionListID: listConfig.ID,
      ListID: listConfig.ListID,
      AddedCount: addedCount,
      RevokedCount: revokedCount,
      UnchangedCount: unchangedCount,
      TotalMemberCount: activeMembersByKey.size,
      SyncedAt: now,
      Errors: errors,
    };
  }

  /** Syncs every `Status = 'Active'` and `AutoSync = 1` managed suppression list. */
  public async SyncAllActiveLists(
    contextUser: UserInfo,
    options: SyncSuppressionListOptions = {},
  ): Promise<SyncSuppressionListResult[]> {
    const md = resolveProvider(options.Provider);
    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJCommunicationSuppressionListEntity>(
      {
        EntityName: 'MJ: Communication Suppression Lists',
        ExtraFilter: `Status='Active' AND AutoSync=1`,
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading active suppression lists: ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    const results: SyncSuppressionListResult[] = [];
    for (const list of res.Results) {
      results.push(await this.SyncList(list.ID, contextUser, options));
    }
    return results;
  }

  private async loadSuppressionList(
    rv: RunView,
    suppressionListID: string,
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionListEntity | null> {
    const res = await rv.RunView<MJCommunicationSuppressionListEntity>(
      {
        EntityName: 'MJ: Communication Suppression Lists',
        ExtraFilter: `ID='${EscapeSQLString(suppressionListID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading suppression list '${suppressionListID}': ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    return res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadSourceList(
    rv: RunView,
    listID: string,
    contextUser: UserInfo,
  ): Promise<MJListEntity | null> {
    const res = await rv.RunView<MJListEntity>(
      {
        EntityName: 'MJ: Lists',
        ExtraFilter: `ID='${EscapeSQLString(listID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading source list '${listID}': ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    return res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadActiveListMemberIds(
    rv: RunView,
    listID: string,
    contextUser: UserInfo,
  ): Promise<{ Members: Set<string>; LoadedRowCount: number; TotalRowCount?: number }> {
    const res = await rv.RunView<Pick<MJListDetailEntity, 'RecordID' | 'Status'>>(
      {
        EntityName: 'MJ: List Details',
        ExtraFilter: `ListID='${EscapeSQLString(listID)}'`,
        OrderBy: 'ID ASC',
        Fields: ['RecordID', 'Status'],
        IgnoreMaxRows: true,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading list details for list '${listID}': ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    const members = new Set<string>();
    for (const row of res.Results) {
      if (row.Status && INACTIVE_LIST_DETAIL_STATUSES.has(row.Status)) {
        continue;
      }
      const id = row.RecordID?.trim();
      if (id) {
        members.add(id);
      }
    }
    return {
      Members: members,
      LoadedRowCount: res.Results.length,
      TotalRowCount: res.TotalRowCount,
    };
  }

  private async loadOwnedActiveSuppressions(
    rv: RunView,
    suppressionListID: string,
    contextUser: UserInfo,
  ): Promise<{ Rows: MJCommunicationSuppressionEntity[]; LoadedRowCount: number; TotalRowCount?: number }> {
    const res = await rv.RunView<MJCommunicationSuppressionEntity>(
      {
        EntityName: 'MJ: Communication Suppressions',
        ExtraFilter: `CommunicationSuppressionListID='${EscapeSQLString(suppressionListID)}' AND Status='Active'`,
        OrderBy: 'ID ASC',
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading owned suppressions for list '${suppressionListID}': ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    // Enforce ownership in memory too so non-owned rows (NULL or other list IDs) can never be touched.
    const rows = res.Results.filter(
      (row) =>
        row.Status === 'Active' &&
        row.CommunicationSuppressionListID !== null &&
        UUIDsEqual(row.CommunicationSuppressionListID, suppressionListID),
    );
    return {
      Rows: rows,
      LoadedRowCount: res.Results.length,
      TotalRowCount: res.TotalRowCount,
    };
  }

  private async createOwnedSuppression(
    md: IMetadataProvider,
    listConfig: MJCommunicationSuppressionListEntity,
    entityID: string,
    recordID: string,
    now: Date,
    policyID: string | null,
    contextUser: UserInfo,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const usePolicyReason = listConfig.Reason === 'Policy' && Boolean(policyID);
    const reason: MJCommunicationSuppressionEntity['Reason'] = usePolicyReason ? 'Policy' : 'Admin Block';
    const source: MJCommunicationSuppressionEntity['Source'] = listConfig.Reason === 'Policy' ? 'Policy' : 'Admin';

    const supp = await md.GetEntityObject<MJCommunicationSuppressionEntity>(
      'MJ: Communication Suppressions',
      contextUser,
    );
    supp.CommunicationSuppressionListID = listConfig.ID;
    supp.CommunicationEndpointID = null;
    supp.EntityID = entityID;
    supp.RecordID = recordID;
    supp.CommunicationSenderID = listConfig.CommunicationSenderID;
    supp.CommunicationPreferenceID = listConfig.CommunicationPreferenceID;
    supp.BaseMessageTypeID = listConfig.BaseMessageTypeID;
    supp.Reason = reason;
    supp.Source = source;
    supp.Status = 'Active';
    supp.EffectiveAt = now;
    supp.ExpiresAt = null;
    supp.RevokedAt = null;
    supp.RevokedByUserID = null;
    supp.CommunicationSuppressionPolicyID = usePolicyReason ? policyID : null;
    supp.CreatedByUserID = contextUser.ID ?? null;
    supp.Notes = `Synced from suppression list '${listConfig.Name}'`;

    const txProvider = asTransactionalProvider(md);
    const hasRealTransaction = Boolean(txProvider?.SupportsEntityTransactions);

    try {
      await RunInEntityTransaction(txProvider, async () => {
        if (!(await supp.Save())) {
          throw new Error(
            `Failed creating suppression for record '${recordID}': ${supp.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
        try {
          await this.appendSuppressionAudit(
            md,
            {
              SuppressionID: supp.ID,
              Action: 'Created',
              PreviousValue: null,
              NewValue: JSON.stringify({
                Status: supp.Status,
                Reason: supp.Reason,
                CommunicationSuppressionListID: listConfig.ID,
                EntityID: entityID,
                RecordID: recordID,
              }),
              Source: source,
              ChangedByUserID: contextUser.ID ?? null,
              ChangedAt: now,
            },
            contextUser,
          );
        } catch (auditErr) {
          if (!hasRealTransaction) {
            await this.compensateCreatedSuppression(supp);
          }
          throw auditErr;
        }
      });
      return { Success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`SuppressionListService: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  private async revokeOwnedSuppression(
    md: IMetadataProvider,
    row: MJCommunicationSuppressionEntity,
    listConfig: MJCommunicationSuppressionListEntity,
    now: Date,
    contextUser: UserInfo,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const priorSnapshot = {
      Status: row.Status,
      RevokedAt: row.RevokedAt,
      RevokedByUserID: row.RevokedByUserID,
    };
    const prevValue = JSON.stringify({
      Status: row.Status,
      Reason: row.Reason,
      CommunicationSuppressionListID: row.CommunicationSuppressionListID,
      RevokedAt: row.RevokedAt,
    });
    const source: MJCommunicationConsentAuditLogEntity['Source'] =
      listConfig.Reason === 'Policy' ? 'Policy' : 'Admin';
    const txProvider = asTransactionalProvider(md);
    const hasRealTransaction = Boolean(txProvider?.SupportsEntityTransactions);

    try {
      await RunInEntityTransaction(txProvider, async () => {
        row.Status = 'Revoked';
        row.RevokedAt = now;
        row.RevokedByUserID = contextUser.ID ?? null;

        if (!(await row.Save())) {
          row.Status = priorSnapshot.Status;
          row.RevokedAt = priorSnapshot.RevokedAt;
          row.RevokedByUserID = priorSnapshot.RevokedByUserID;
          throw new Error(
            `Failed revoking suppression '${row.ID}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }

        try {
          await this.appendSuppressionAudit(
            md,
            {
              SuppressionID: row.ID,
              Action: 'Revoked',
              PreviousValue: prevValue,
              NewValue: JSON.stringify({
                Status: 'Revoked',
                RevokedAt: now.toISOString(),
                CommunicationSuppressionListID: listConfig.ID,
              }),
              Source: source,
              ChangedByUserID: contextUser.ID ?? null,
              ChangedAt: now,
            },
            contextUser,
          );
        } catch (auditErr) {
          if (!hasRealTransaction) {
            await this.compensateRevokedSuppression(row, priorSnapshot);
          }
          throw auditErr;
        }
      });
      return { Success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`SuppressionListService: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  private async compensateCreatedSuppression(supp: MJCommunicationSuppressionEntity): Promise<void> {
    try {
      if (typeof supp.Delete === 'function') {
        await supp.Delete();
      }
    } catch (rollbackErr) {
      LogError(
        `SuppressionListService: compensating delete after audit failure failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
      );
    }
  }

  private async compensateRevokedSuppression(
    row: MJCommunicationSuppressionEntity,
    priorSnapshot: Pick<MJCommunicationSuppressionEntity, 'Status' | 'RevokedAt' | 'RevokedByUserID'>,
  ): Promise<void> {
    try {
      row.Status = priorSnapshot.Status;
      row.RevokedAt = priorSnapshot.RevokedAt;
      row.RevokedByUserID = priorSnapshot.RevokedByUserID;
      await row.Save();
    } catch (rollbackErr) {
      LogError(
        `SuppressionListService: compensating restore after audit failure failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
      );
    }
  }

  private async appendSuppressionAudit(
    md: IMetadataProvider,
    input: {
      SuppressionID: string;
      Action: MJCommunicationConsentAuditLogEntity['Action'];
      PreviousValue: string | null;
      NewValue: string;
      Source: MJCommunicationConsentAuditLogEntity['Source'];
      ChangedByUserID: string | null;
      ChangedAt: Date;
    },
    contextUser: UserInfo,
  ): Promise<void> {
    const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
      'MJ: Communication Consent Audit Logs',
      contextUser,
    );
    audit.CommunicationSuppressionID = input.SuppressionID;
    audit.CommunicationPrincipalPreferenceID = null;
    audit.Action = input.Action;
    audit.PreviousValue = input.PreviousValue;
    audit.NewValue = input.NewValue;
    audit.Source = input.Source;
    audit.ChangedByUserID = input.ChangedByUserID;
    audit.ChangedAt = input.ChangedAt;
    if (!(await audit.Save())) {
      throw new Error(
        `Failed saving suppression audit log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }
}

function asTransactionalProvider(
  provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
  return isTransactionalProvider(provider) ? provider : undefined;
}

function isTransactionalProvider(
  provider: object,
): provider is Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> {
  return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

function isSingleUuidPrimaryKey(entityInfo: Pick<EntityInfo, 'PrimaryKeys'> | undefined): boolean {
  if (!entityInfo || !Array.isArray(entityInfo.PrimaryKeys) || entityInfo.PrimaryKeys.length !== 1) {
    return false;
  }
  return entityInfo.PrimaryKeys.every((pkField) => {
    if (typeof pkField.IsUniqueIdentifier === 'boolean') {
      return pkField.IsUniqueIdentifier;
    }
    const typeName = typeof pkField.Type === 'string' ? pkField.Type.trim().toLowerCase() : '';
    return typeName === 'uniqueidentifier' || typeName === 'uuid';
  });
}

function normalizeListRecordId(recordId: string, isUuidPk: boolean): string {
  return isUuidPk ? NormalizeUUID(recordId) : recordId;
}

function resolveProvider(provider?: IMetadataProvider): IMetadataProvider {
  const md = provider ?? CommunicationEngineBase.Instance.ProviderToUse ?? Metadata.Provider;
  if (!md) {
    throw new Error('Metadata provider is not initialized');
  }
  return md;
}
