import { RegisterClass } from '@memberjunction/global';
import {
  BaseInboxBackgroundSyncExecutor,
  INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY,
  type InboxBackgroundAccountSyncOutcome,
  type InboxBackgroundAccountSyncRequest,
  type InboxReauthReconcileOutcome,
  type InboxReauthReconcileRequest,
} from '@memberjunction/scheduling-engine';
import { GetSharedInboxService } from '../operations/inbox-remote-operations.js';
import { CreateAccountSyncLeaseOwner } from './inbox-account-sync-lease.js';

/**
 * ClassFactory-registered bridge letting `InboxBackgroundSyncScheduledJobDriver`
 * invoke the canonical `InboxService.SyncAccount` path directly under the account owner's
 * `UserInfo` (`ContextUser`) and run independent reauth lifecycle reconciliation (R2-H05/H07/M01).
 */
@RegisterClass(BaseInboxBackgroundSyncExecutor, INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY)
export class InboxServiceBackgroundSyncExecutor extends BaseInboxBackgroundSyncExecutor {
  public async SyncAccount(
    request: InboxBackgroundAccountSyncRequest,
  ): Promise<InboxBackgroundAccountSyncOutcome> {
    const svc = GetSharedInboxService();
    const res = await svc.SyncAccount(request.Provider, request.OwnerUser, request.AccountID, false, {
      Mode: 'background',
      LeaseOwner: CreateAccountSyncLeaseOwner('bg-job'),
      LeaseDurationSeconds: request.LeaseDurationSeconds,
      RequireBackgroundDue: request.RequireBackgroundDue ?? true,
      AllowedDriverClasses: request.AllowedDriverClasses ? [...request.AllowedDriverClasses] : undefined,
      AllowedAccountIDs: request.AllowedAccountIDs ? [...request.AllowedAccountIDs] : undefined,
      OnHeartbeat: request.OnHeartbeat,
      ScheduleTuning: {
        JitterMaxPercent: request.JitterMaxPercent,
        BaseBackoffSeconds: request.BaseBackoffSeconds,
        MaxBackoffMinutes: request.MaxBackoffMinutes,
      },
    });
    return {
      Success: res.Success,
      SyncedThreads: res.SyncedThreads,
      SyncedMessages: res.SyncedMessages,
      AlreadyInProgress: res.AlreadyInProgress,
      LeaseLost: res.LeaseLost,
      BookkeepingFailed: res.BookkeepingFailed,
      HealthStatus: res.HealthStatus,
      RetryAfterSeconds: res.RetryAfterSeconds,
      ReauthNotified: res.ReauthNotified,
      AdminConsentRequired: res.AdminConsentRequired,
      MissingScopes: res.MissingScopes,
      NextBackgroundSyncAt: res.NextBackgroundSyncAt,
      ErrorMessage: res.ErrorMessage,
    };
  }

  public override async ReconcileReauthAccounts(
    request: InboxReauthReconcileRequest,
  ): Promise<InboxReauthReconcileOutcome> {
    const svc = GetSharedInboxService();
    return svc.ReconcileReauthAccounts(request.Provider, request.SystemUser, {
      AccountIDs: request.AccountIDs,
      ChannelDriverClasses: request.ChannelDriverClasses,
    });
  }
}
