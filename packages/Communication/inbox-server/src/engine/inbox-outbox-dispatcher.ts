import { BaseSingleton, EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { InboxService } from './inbox-service.js';

/** Default polling interval for the background Server Undo Outbox & approval dispatcher. */
const DEFAULT_DISPATCH_INTERVAL_MS = 2_000; // 2s cadence keeps 10s Undo Outbox dispatch responsive

/**
 * Result returned by a single sweep of {@link InboxOutboxDispatcher.RunOnce}.
 */
export interface InboxOutboxSweepResult {
  OwnersProcessed: number;
  FlushedCount: number;
  ApprovedSentCount: number;
  RejectedCancelledCount: number;
  WokeSnoozedCount: number;
  Errors: string[];
}

/**
 * Production server-side worker that drains elapsed `Queued Undo` messages and
 * resolved `MJ: AI Agent Requests` approvals for each owning user.
 *
 * Uses a `discoveryUser` (e.g. server system user) ONLY to discover owner IDs,
 * and ALWAYS executes dispatch, governance re-evaluation, and channel driver calls
 * strictly under each message's own real owning `UserInfo` from {@link UserCache}.
 * Deactivated users (`!ownerUser.IsActive`) never dispatch queued sends — their
 * pending messages are cancelled deterministically.
 */
export class InboxOutboxDispatcher extends BaseSingleton<InboxOutboxDispatcher> {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  protected constructor() {
    super();
  }

  public static get Instance(): InboxOutboxDispatcher {
    return super.getInstance<InboxOutboxDispatcher>();
  }

  /**
   * Start the background sweep timer (`.unref()` so it never blocks process shutdown).
   */
  public Start(
    provider: IMetadataProvider,
    discoveryUser: UserInfo,
    serviceFactory: () => InboxService,
    intervalMs: number = DEFAULT_DISPATCH_INTERVAL_MS,
  ): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.RunOnce(provider, discoveryUser, serviceFactory())
        .catch((err) => {
          LogError(`InboxOutboxDispatcher sweep failed: ${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          this.running = false;
        });
    }, intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  /** Stop the background sweep timer cleanly. */
  public Stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Execute a single deterministic sweep across all owners with pending outbox
   * (`Queued Undo`) or approval (`Pending Approval`) messages.
   */
  public async RunOnce(
    provider: IMetadataProvider,
    discoveryUser: UserInfo,
    service: InboxService,
    now: Date = new Date(),
  ): Promise<InboxOutboxSweepResult> {
    const wakeOutcome = await service.WakeExpiredSnoozedThreads(provider, discoveryUser, now);
    const errors: string[] = [...wakeOutcome.Errors];

    const rv = RunView.FromMetadataProvider(provider);
    const pendingOwnersRes = await rv.RunView<{ OwnerUserID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['OwnerUserID'],
        ExtraFilter: `OutboxState IN ('Queued Undo', 'Pending Approval')`,
        BypassCache: true,
        ResultType: 'simple',
      },
      discoveryUser,
    );

    if (!pendingOwnersRes.Success) {
      errors.push(pendingOwnersRes.ErrorMessage || 'Failed to discover pending Inbox owners.');
      return {
        OwnersProcessed: 0,
        FlushedCount: 0,
        ApprovedSentCount: 0,
        RejectedCancelledCount: 0,
        WokeSnoozedCount: wakeOutcome.WokeCount,
        Errors: errors,
      };
    }

    const uniqueOwnerIds = new UUIDSet();
    const ownerIds: string[] = [];
    for (const row of pendingOwnersRes.Results) {
      if (row.OwnerUserID && !uniqueOwnerIds.Has(row.OwnerUserID)) {
        uniqueOwnerIds.Add(row.OwnerUserID);
        ownerIds.push(row.OwnerUserID);
      }
    }

    let ownersProcessed = 0;
    let flushedCount = 0;
    let approvedSentCount = 0;
    let rejectedCancelledCount = 0;

    for (const ownerId of ownerIds) {
      try {
        const ownerUser = await this.loadOwnerUser(ownerId);
        if (!ownerUser) {
          errors.push(`Could not load owning user '${ownerId}' for Inbox outbox dispatch.`);
          continue;
        }
        if (!ownerUser.IsActive) {
          const cancelled = await service.CancelPendingForInactiveUser(provider, discoveryUser, ownerId);
          rejectedCancelledCount += cancelled;
          continue;
        }
        ownersProcessed++;
        try {
          flushedCount += await service.FlushDueOutboxMessages(provider, ownerUser, now, (msg) => {
            errors.push(msg);
          });
        } catch (flushErr) {
          const detail = flushErr instanceof Error ? flushErr.message : String(flushErr);
          const msg = `Inbox outbox flush failed for owner '${ownerId}': ${detail}`;
          LogError(msg);
          errors.push(msg);
        }
        try {
          const approvalOutcome = await service.ProcessApprovedSendRequests(provider, ownerUser);
          approvedSentCount += approvalOutcome.SentCount;
          rejectedCancelledCount += approvalOutcome.CancelledCount;
          errors.push(...approvalOutcome.Errors);
        } catch (approvalErr) {
          const detail = approvalErr instanceof Error ? approvalErr.message : String(approvalErr);
          const msg = `Inbox approval processing failed for owner '${ownerId}': ${detail}`;
          LogError(msg);
          errors.push(msg);
        }
      } catch (ownerErr) {
        const detail = ownerErr instanceof Error ? ownerErr.message : String(ownerErr);
        const msg = `Inbox outbox sweep failed for owner '${ownerId}': ${detail}`;
        LogError(msg);
        errors.push(msg);
      }
    }

    return {
      OwnersProcessed: ownersProcessed,
      FlushedCount: flushedCount,
      ApprovedSentCount: approvedSentCount,
      RejectedCancelledCount: rejectedCancelledCount,
      WokeSnoozedCount: wakeOutcome.WokeCount,
      Errors: errors,
    };
  }

  private async loadOwnerUser(userId: string): Promise<UserInfo | null> {
    const trimmed = EscapeSQLString(userId);
    if (!trimmed) {
      return null;
    }
    const found = await UserCache.Instance.FindUser({ ID: userId });
    return found ?? null;
  }
}
