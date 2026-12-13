import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationSuppressionEntity,
  MJCommunicationSuppressionListEntity,
  MJListDetailEntity,
  MJListEntity,
} from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

/** Input parameters for {@link SuppressionListService.SyncList}. */
export interface SyncSuppressionListParams {
  /** ID of the `MJ: Communication Suppression Lists` record to synchronize. */
  SuppressionListID: string;
  /** Acting MJ user performing the sync. */
  ContextUser: UserInfo;
  /** Optional metadata provider override for multi-provider environments. */
  Provider?: IMetadataProvider;
  /** Required only when `SuppressionList.Reason === 'Policy'` (`CK_CommunicationSuppression_PolicyLink`). */
  CommunicationSuppressionPolicyID?: string | null;
  /** Optional deterministic timestamp override for testing. */
  Now?: Date;
}

/** Result summary returned by {@link SuppressionListService.SyncList}. */
export interface SyncSuppressionListResult {
  Success: boolean;
  SuppressionListID: string;
  ListID: string;
  ActiveMemberCount: number;
  AddedCount: number;
  RevokedCount: number;
  UnchangedCount: number;
  SkippedReason?: 'ListNotActive';
}

const EXCLUDED_LIST_DETAIL_STATUSES: ReadonlySet<MJListDetailEntity['Status']> = new Set([
  'Disabled',
  'Error',
  'Rejected',
]);

/**
 * Performs non-destructive delta synchronization from an `MJ: Lists` audience into
 * `MJ: Communication Suppressions` rows tagged with `CommunicationSuppressionListID`.
 *
 * Ownership safety: list-removal revocations apply ONLY to active suppressions whose
 * `CommunicationSuppressionListID` matches the synced list. Manual `Admin Block` suppressions
 * (owned by another list or unlinked), `User Unsubscribe`, and `Hard Bounce` suppressions are
 * never altered.
 */
export class SuppressionListService extends BaseSingleton<SuppressionListService> {
  public static get Instance(): SuppressionListService {
    return super.getInstance<SuppressionListService>();
  }

  /**
   * Static convenience wrapper forwarding to {@link SuppressionListService.Instance.SyncList}.
   */
  public static async SyncList(params: SyncSuppressionListParams): Promise<SyncSuppressionListResult> {
    return SuppressionListService.Instance.SyncList(params);
  }

  /**
   * Synchronizes members of the configured `MJ: Lists` record into owned rows in
   * `MJ: Communication Suppressions`.
   */
  public async SyncList(params: SyncSuppressionListParams): Promise<SyncSuppressionListResult> {
    const md = params.Provider ?? CommunicationEngineBase.Instance.ProviderToUse;
    if (!md) {
      throw new Error('Metadata provider is not initialized on CommunicationEngineBase');
    }
    const rv = RunView.FromMetadataProvider(md);
    const now = params.Now ?? new Date();

    const suppList = await this.loadSuppressionList(rv, params.SuppressionListID, params.ContextUser);
    if (suppList.Status !== 'Active') {
      return {
        Success: true,
        SuppressionListID: suppList.ID,
        ListID: suppList.ListID,
        ActiveMemberCount: 0,
        AddedCount: 0,
        RevokedCount: 0,
        UnchangedCount: 0,
        SkippedReason: 'ListNotActive',
      };
    }

    const listEntity = await this.loadSourceList(rv, suppList.ListID, params.ContextUser);
    const activeMembers = await this.loadActiveListMemberIds(rv, suppList.ListID, params.ContextUser);

    // Load candidate suppressions for this suppression list ID. Filtering in SQL and verifying in
    // memory ensures only rows owned by this exact CommunicationSuppressionListID are modified.
    const existingRes = await rv.RunView<MJCommunicationSuppressionEntity>(
      {
        EntityName: 'MJ: Communication Suppressions',
        ExtraFilter: `CommunicationSuppressionListID='${EscapeSQLString(suppList.ID)}' AND Status='Active'`,
        ResultType: 'entity_object',
      },
      params.ContextUser,
    );
    if (!existingRes.Success) {
      throw new Error(existingRes.ErrorMessage || 'Failed to load owned suppressions for list sync');
    }

    const ownedActiveRows = existingRes.Results.filter(
      (row) =>
        row.CommunicationSuppressionListID !== null &&
        UUIDsEqual(row.CommunicationSuppressionListID, suppList.ID) &&
        row.Reason !== 'User Unsubscribe' &&
        row.Reason !== 'Hard Bounce',
    );

    const activeByRecordId = new Map<string, MJCommunicationSuppressionEntity>();
    for (const row of ownedActiveRows) {
      if (row.RecordID) {
        activeByRecordId.set(row.RecordID, row);
      }
    }

    const memberSet = new Set<string>(activeMembers);
    let addedCount = 0;
    let unchangedCount = 0;
    let revokedCount = 0;

    // 1. Add missing active suppressions for current list members
    const auditSource: MJCommunicationConsentAuditLogEntity['Source'] =
      suppList.Reason === 'Policy' ? 'Policy' : 'Import';
    const suppSource: MJCommunicationSuppressionEntity['Source'] =
      suppList.Reason === 'Policy' ? 'Policy' : 'Import';

    for (const recordID of memberSet) {
      if (activeByRecordId.has(recordID)) {
        unchangedCount++;
        continue;
      }

      const supp = await md.GetEntityObject<MJCommunicationSuppressionEntity>(
        'MJ: Communication Suppressions',
        params.ContextUser,
      );
      supp.CommunicationEndpointID = null;
      supp.EntityID = listEntity.EntityID;
      supp.RecordID = recordID;
      supp.CommunicationSenderID = suppList.CommunicationSenderID ?? null;
      supp.CommunicationPreferenceID = suppList.CommunicationPreferenceID ?? null;
      supp.BaseMessageTypeID = suppList.BaseMessageTypeID ?? null;
      supp.Reason = suppList.Reason;
      supp.CommunicationSuppressionPolicyID =
        suppList.Reason === 'Policy' ? (params.CommunicationSuppressionPolicyID ?? null) : null;
      supp.Source = suppSource;
      supp.Status = 'Active';
      supp.EffectiveAt = now;
      supp.RevokedAt = null;
      supp.CommunicationSuppressionListID = suppList.ID;
      supp.CreatedByUserID = params.ContextUser.ID;

      if (!(await supp.Save())) {
        throw new Error(supp.LatestResult?.CompleteMessage || `Failed to create list suppression for ${recordID}`);
      }

      await this.writeSuppressionAudit(
        md,
        params.ContextUser,
        {
          SuppressionID: supp.ID,
          Action: 'Created',
          PreviousValue: null,
          NewValue: JSON.stringify({
            Reason: suppList.Reason,
            CommunicationSuppressionListID: suppList.ID,
            EntityID: listEntity.EntityID,
            RecordID: recordID,
          }),
          Source: auditSource,
          Now: now,
        },
      );
      addedCount++;
    }

    // 2. Revoke active rows owned by THIS list whose RecordID is no longer in the list
    for (const row of ownedActiveRows) {
      if (row.RecordID && memberSet.has(row.RecordID)) {
        continue;
      }
      const prev = JSON.stringify({
        Status: row.Status,
        Reason: row.Reason,
        CommunicationSuppressionListID: row.CommunicationSuppressionListID,
      });
      row.Status = 'Revoked';
      row.RevokedAt = now;
      if (!(await row.Save())) {
        throw new Error(row.LatestResult?.CompleteMessage || `Failed to revoke removed list suppression ${row.ID}`);
      }
      await this.writeSuppressionAudit(
        md,
        params.ContextUser,
        {
          SuppressionID: row.ID,
          Action: 'Revoked',
          PreviousValue: prev,
          NewValue: JSON.stringify({
            Status: 'Revoked',
            RevokedAt: now.toISOString(),
            CommunicationSuppressionListID: suppList.ID,
          }),
          Source: auditSource,
          Now: now,
        },
      );
      revokedCount++;
    }

    suppList.LastSyncedAt = now;
    if (!(await suppList.Save())) {
      throw new Error(suppList.LatestResult?.CompleteMessage || `Failed to update LastSyncedAt on suppression list ${suppList.ID}`);
    }

    return {
      Success: true,
      SuppressionListID: suppList.ID,
      ListID: suppList.ListID,
      ActiveMemberCount: memberSet.size,
      AddedCount: addedCount,
      RevokedCount: revokedCount,
      UnchangedCount: unchangedCount,
    };
  }

  private async loadSuppressionList(
    rv: RunView,
    id: string,
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionListEntity> {
    const res = await rv.RunView<MJCommunicationSuppressionListEntity>(
      {
        EntityName: 'MJ: Communication Suppression Lists',
        ExtraFilter: `ID='${EscapeSQLString(id)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(res.ErrorMessage || `Failed to load suppression list ${id}`);
    }
    if (res.Results.length === 0) {
      throw new Error(`CommunicationSuppressionList '${id}' not found`);
    }
    return res.Results[0];
  }

  private async loadSourceList(rv: RunView, listId: string, contextUser: UserInfo): Promise<MJListEntity> {
    const res = await rv.RunView<MJListEntity>(
      {
        EntityName: 'MJ: Lists',
        ExtraFilter: `ID='${EscapeSQLString(listId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(res.ErrorMessage || `Failed to load MJ: Lists record ${listId}`);
    }
    if (res.Results.length === 0) {
      throw new Error(`Source List '${listId}' not found`);
    }
    return res.Results[0];
  }

  private async loadActiveListMemberIds(rv: RunView, listId: string, contextUser: UserInfo): Promise<string[]> {
    const res = await rv.RunView<MJListDetailEntity>(
      {
        EntityName: 'MJ: List Details',
        ExtraFilter: `ListID='${EscapeSQLString(listId)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(res.ErrorMessage || `Failed to load List Details for List '${listId}'`);
    }
    const ids: string[] = [];
    for (const detail of res.Results) {
      if (detail.Status && EXCLUDED_LIST_DETAIL_STATUSES.has(detail.Status)) continue;
      if (detail.RecordID) ids.push(detail.RecordID);
    }
    return ids;
  }

  private async writeSuppressionAudit(
    md: IMetadataProvider,
    contextUser: UserInfo,
    entry: {
      SuppressionID: string;
      Action: MJCommunicationConsentAuditLogEntity['Action'];
      PreviousValue: string | null;
      NewValue: string;
      Source: MJCommunicationConsentAuditLogEntity['Source'];
      Now: Date;
    },
  ): Promise<void> {
    const audit = await md.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
      'MJ: Communication Consent Audit Logs',
      contextUser,
    );
    audit.CommunicationSuppressionID = entry.SuppressionID;
    audit.CommunicationPrincipalPreferenceID = null;
    audit.Action = entry.Action;
    audit.PreviousValue = entry.PreviousValue;
    audit.NewValue = entry.NewValue;
    audit.Source = entry.Source;
    audit.ChangedAt = entry.Now;
    audit.ChangedByUserID = contextUser.ID;
    if (!(await audit.Save())) {
      throw new Error(audit.LatestResult?.CompleteMessage || 'Failed to save suppression audit entry');
    }
  }
}
