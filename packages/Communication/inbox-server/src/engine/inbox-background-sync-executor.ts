import { RegisterClass } from '@memberjunction/global';
import {
  BaseInboxBackgroundSyncExecutor,
  INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY,
  type InboxBackgroundAccountSyncOutcome,
  type InboxBackgroundAccountSyncRequest,
} from '@memberjunction/scheduling-engine';
import { GetSharedInboxService } from '../operations/inbox-remote-operations.js';
import { CreateAccountSyncLeaseOwner } from './inbox-account-sync-lease.js';

/**
 * ClassFactory-registered bridge letting `InboxBackgroundSyncScheduledJobDriver`
 * invoke the canonical `InboxService.SyncAccount` path directly under the account owner's
 * `UserInfo` (`ContextUser`) — zero duplicated sync logic.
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
      NextBackgroundSyncAt: res.NextBackgroundSyncAt,
      ErrorMessage: res.ErrorMessage,
    };
  }
}
