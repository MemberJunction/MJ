import { BaseSingleton, EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJUserEntity, MJUserRoleEntity } from '@memberjunction/core-entities';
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
  Errors: string[];
}

/**
 * Production server-side worker that drains elapsed `Queued Undo` messages and
 * resolved `MJ: AI Agent Requests` approvals for each owning user.
 *
 * Uses a `discoveryUser` (e.g. server system user) ONLY to discover owner IDs,
 * and ALWAYS executes dispatch, governance re-evaluation, and channel driver calls
 * strictly under each message's own owning `UserInfo` (with real `UserRoles` loaded)!
 */
export class InboxOutboxDispatcher extends BaseSingleton<InboxOutboxDispatcher> {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  public constructor() {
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
      return {
        OwnersProcessed: 0,
        FlushedCount: 0,
        ApprovedSentCount: 0,
        RejectedCancelledCount: 0,
        Errors: [pendingOwnersRes.ErrorMessage || 'Failed to discover pending Inbox owners.'],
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
    const errors: string[] = [];

    for (const ownerId of ownerIds) {
      const ownerUser = await this.loadOwnerUser(provider, discoveryUser, ownerId);
      if (!ownerUser) {
        errors.push(`Could not load owning user '${ownerId}' for Inbox outbox dispatch.`);
        continue;
      }
      ownersProcessed++;
      flushedCount += await service.FlushDueOutboxMessages(provider, ownerUser, now);
      const approvalOutcome = await service.ProcessApprovedSendRequests(provider, ownerUser);
      approvedSentCount += approvalOutcome.SentCount;
      rejectedCancelledCount += approvalOutcome.CancelledCount;
      errors.push(...approvalOutcome.Errors);
    }

    return {
      OwnersProcessed: ownersProcessed,
      FlushedCount: flushedCount,
      ApprovedSentCount: approvedSentCount,
      RejectedCancelledCount: rejectedCancelledCount,
      Errors: errors,
    };
  }

  private async loadOwnerUser(
    provider: IMetadataProvider,
    discoveryUser: UserInfo,
    userId: string,
  ): Promise<UserInfo | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const safeId = EscapeSQLString(userId);
    const [userRes, roleRes] = await Promise.all([
      rv.RunView<MJUserEntity>(
        {
          EntityName: 'MJ: Users',
          ExtraFilter: `ID = '${safeId}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        discoveryUser,
      ),
      rv.RunView<MJUserRoleEntity>(
        {
          EntityName: 'MJ: User Roles',
          ExtraFilter: `UserID = '${safeId}'`,
          ResultType: 'simple',
        },
        discoveryUser,
      ),
    ]);

    if (!userRes.Success || userRes.Results.length === 0) {
      return null;
    }
    const entity = userRes.Results[0];
    const roles = roleRes.Success ? roleRes.Results : [];
    return {
      ID: entity.ID,
      Name: entity.Name,
      Email: entity.Email,
      Type: entity.Type,
      IsActive: entity.IsActive,
      LinkedEntityID: entity.LinkedEntityID,
      LinkedEntityRecordID: entity.LinkedEntityRecordID,
      UserRoles: roles,
    } as unknown as UserInfo;
  }
}
