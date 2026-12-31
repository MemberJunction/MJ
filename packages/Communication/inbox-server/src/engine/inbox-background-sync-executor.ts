import { RegisterClass } from '@memberjunction/global';
import {
  BaseInboxBackgroundSyncExecutor,
  INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY,
  type InboxBackgroundAccountSyncOutcome,
  type InboxBackgroundAccountSyncRequest,
} from '@memberjunction/scheduling-engine';
import { GetSharedInboxService } from '../operations/inbox-remote-operations.js';

/**
 * Concrete `BaseInboxBackgroundSyncExecutor` registered by `@memberjunction/inbox-server`.
 * Invokes `InboxService.SyncAccount` directly under the account owner's `UserInfo` so
 * cursors, atomic DB leases, deterministic rules, linking, triage, backoff, and once-only
 * reauth alerts run through the exact same single sync path as foreground `Inbox.SyncAccount`.
 */
@RegisterClass(BaseInboxBackgroundSyncExecutor, INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY)
export class InboxServiceBackgroundSyncExecutor extends BaseInboxBackgroundSyncExecutor {
  public async SyncAccount(
    request: InboxBackgroundAccountSyncRequest,
  ): Promise<InboxBackgroundAccountSyncOutcome> {
    return GetSharedInboxService().SyncAccount(
      request.Provider,
      request.OwnerUser,
      request.AccountID,
      false,
      {
        Mode: 'background',
        LeaseDurationSeconds: request.LeaseDurationSeconds,
        OnHeartbeat: request.OnHeartbeat,
        ScheduleTuning: {
          JitterMaxPercent: request.JitterMaxPercent,
          BaseBackoffSeconds: request.BaseBackoffSeconds,
          MaxBackoffMinutes: request.MaxBackoffMinutes,
        },
      },
    );
  }
}
