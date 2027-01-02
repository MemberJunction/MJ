import {
  RunView,
  type IMetadataProvider,
  type IRunViewProvider,
} from '@memberjunction/core';
import {
  InboxGetNotificationOperation,
  InboxListFeedOperation,
  type InboxListFeedInput,
  type MJAIAgentRequestEntity,
  type MJUserNotificationEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  BuildAgentRequestFormModel,
  ParseAgentRequestConfig,
  type AgentRequestFormModel,
  type InboxFeedItem,
  type InboxFeedViewCounts,
  type InboxNotificationFeedItem,
  type NotificationFeedRecord,
  type NotificationResolvedBanner,
} from '@memberjunction/notifications-core';

/** User setting key persisting dismissal of the zero-accounts Connect Accounts banner (via `UserInfoEngine`). */
export const INBOX_HIDE_CONNECT_BANNER_SETTING_KEY = 'mj.inbox.hideConnectAccountsBanner.v1';

/** Parsed result returned by `InboxNotificationAdapter.ListUnifiedFeed`. */
export interface ParsedInboxFeedResult {
  Items: InboxFeedItem[];
  TotalCount: number;
  HasMore: boolean;
  NextCursor: string | null;
  NeedsYouItems: InboxFeedItem[];
  NeedsYouTotal: number;
  NeedsYouHasMore: boolean;
  NeedsYouNextCursor: string | null;
  ViewCounts: InboxFeedViewCounts;
}

/** Parsed result returned by `InboxNotificationAdapter.GetOwnedNotification`. */
export interface OwnedNotificationResult {
  Found: boolean;
  Reason: 'not_found_or_forbidden' | null;
  Item: InboxNotificationFeedItem | null;
  ResolvedBanner: NotificationResolvedBanner | null;
}

/** Result of submitting an Agent Request decision from Unified Inbox. */
export interface AgentRequestSubmitResult {
  Success: boolean;
  ErrorMessage?: string;
}

const EMPTY_VIEW_COUNTS: InboxFeedViewCounts = {
  Inbox: 0,
  InboxUnread: 0,
  NeedsReply: 0,
  NeedsYou: 0,
  Notifications: 0,
  NotificationsUnread: 0,
  Unread: 0,
  Starred: 0,
  Snoozed: 0,
  Archive: 0,
  Sent: 0,
  Attachments: 0,
  Trash: 0,
};

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Caps a single client Mark-All-Read batch so each TransactionGroup stays bounded. */
const MAX_MARK_ALL_READ_BATCH = 200; // prevents oversized single TransactionGroup payloads

/** Maximum sequential batches executed by MarkAllNotificationsRead before yielding back to the UI. */
const MAX_MARK_ALL_READ_ROUNDS = 10; // bounds total work per click (up to 2,000 unread items)

/** Result returned by {@link InboxNotificationAdapter.MarkAllNotificationsRead}. */
export interface MarkAllReadResult {
  UpdatedCount: number;
  HasRemaining: boolean;
  Failed: boolean;
}

function resolveRunViewProvider(provider: IMetadataProvider): IRunViewProvider | null {
  const candidate = provider as Partial<IRunViewProvider>;
  return typeof candidate.RunView === 'function' ? (candidate as IRunViewProvider) : null;
}

/**
 * Thin L3A remote adapter for Unified Inbox notifications (`Inbox.ListFeed`,
 * `Inbox.GetNotification`), owner-scoped read/done toggles, and inline Agent Request responses.
 */
export class InboxNotificationAdapter {
  constructor(private readonly provider: IMetadataProvider) {}

  public async ListUnifiedFeed(input: InboxListFeedInput): Promise<ParsedInboxFeedResult> {
    const res = await new InboxListFeedOperation().Execute(input, { provider: this.provider });
    if (!res.Success || !res.Output) {
      throw new Error(res.ErrorMessage ?? 'Failed to load unified Inbox feed.');
    }

    const items = safeParseJson<InboxFeedItem[]>(res.Output.ItemsJSON, []);
    const needsYouItems = safeParseJson<InboxFeedItem[]>(res.Output.NeedsYouItemsJSON, []);
    const viewCounts = safeParseJson<InboxFeedViewCounts>(res.Output.ViewCountsJSON, { ...EMPTY_VIEW_COUNTS });

    return {
      Items: Array.isArray(items) ? items : [],
      TotalCount: res.Output.TotalCount ?? 0,
      HasMore: Boolean(res.Output.HasMore),
      NextCursor: res.Output.NextCursor ?? null,
      NeedsYouItems: Array.isArray(needsYouItems) ? needsYouItems : [],
      NeedsYouTotal: res.Output.NeedsYouTotal ?? 0,
      NeedsYouHasMore: Boolean(res.Output.NeedsYouHasMore),
      NeedsYouNextCursor: res.Output.NeedsYouNextCursor ?? null,
      ViewCounts: viewCounts,
    };
  }

  public async GetOwnedNotification(notificationId: string): Promise<OwnedNotificationResult> {
    const trimmed = notificationId.trim();
    if (!trimmed) {
      return { Found: false, Reason: 'not_found_or_forbidden', Item: null, ResolvedBanner: null };
    }
    const res = await new InboxGetNotificationOperation().Execute(
      { NotificationID: trimmed },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output || !res.Output.Found) {
      return {
        Found: false,
        Reason: res.Output?.Reason ?? 'not_found_or_forbidden',
        Item: null,
        ResolvedBanner: null,
      };
    }

    const item = safeParseJson<InboxNotificationFeedItem | null>(res.Output.ItemJSON, null);
    const banner = safeParseJson<NotificationResolvedBanner | null>(res.Output.ResolvedBannerJSON, null);
    if (!item) {
      return { Found: false, Reason: 'not_found_or_forbidden', Item: null, ResolvedBanner: null };
    }
    return {
      Found: true,
      Reason: null,
      Item: item,
      ResolvedBanner: banner,
    };
  }

  public async MarkNotificationRead(notificationId: string, unread: boolean): Promise<boolean> {
    // notification-writer-ok: client read-state toggle on caller's own notification
    const entity = await this.provider.GetEntityObject<MJUserNotificationEntity>(
      'MJ: User Notifications',
      this.provider.CurrentUser,
    );
    const loaded = await entity.Load(notificationId);
    if (!loaded) return false;
    entity.Unread = unread;
    return await entity.Save();
  }

  public async MarkNotificationDone(notificationId: string): Promise<boolean> {
    // notification-writer-ok: client action-done toggle on caller's own notification
    const entity = await this.provider.GetEntityObject<MJUserNotificationEntity>(
      'MJ: User Notifications',
      this.provider.CurrentUser,
    );
    const loaded = await entity.Load(notificationId);
    if (!loaded) return false;
    entity.ActionCompletedAt = new Date();
    entity.Unread = false;
    return await entity.Save();
  }

  public async MarkAllNotificationsRead(): Promise<MarkAllReadResult> {
    const userId = this.provider.CurrentUser?.ID;
    if (!userId) {
      return { UpdatedCount: 0, HasRemaining: false, Failed: false };
    }
    const rv = new RunView(resolveRunViewProvider(this.provider));
    let totalUpdated = 0;

    for (let round = 0; round < MAX_MARK_ALL_READ_ROUNDS; round++) {
      const result = await rv.RunView<MJUserNotificationEntity>(
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Unread=1`,
          MaxRows: MAX_MARK_ALL_READ_BATCH,
          ResultType: 'entity_object',
        },
        this.provider.CurrentUser,
      );
      if (!result.Success) {
        return { UpdatedCount: totalUpdated, HasRemaining: true, Failed: true };
      }
      if (result.Results.length === 0) {
        return { UpdatedCount: totalUpdated, HasRemaining: false, Failed: false };
      }

      const batchSize = result.Results.length;
      if (typeof this.provider.CreateTransactionGroup === 'function') {
        const tx = await this.provider.CreateTransactionGroup();
        for (const row of result.Results) {
          row.Unread = false;
          row.TransactionGroup = tx;
          await row.Save();
        }
        const committed = await tx.Submit();
        if (!committed) {
          return { UpdatedCount: totalUpdated, HasRemaining: true, Failed: true };
        }
        totalUpdated += batchSize;
      } else {
        let roundUpdated = 0;
        for (const row of result.Results) {
          row.Unread = false;
          row.TransactionGroup = null;
          if (await row.Save()) {
            roundUpdated++;
          }
        }
        totalUpdated += roundUpdated;
        if (roundUpdated === 0) {
          return { UpdatedCount: totalUpdated, HasRemaining: true, Failed: true };
        }
      }

      if (batchSize < MAX_MARK_ALL_READ_BATCH) {
        return { UpdatedCount: totalUpdated, HasRemaining: false, Failed: false };
      }
    }

    return { UpdatedCount: totalUpdated, HasRemaining: true, Failed: false };
  }

  public async LoadAgentRequestForNotification(
    notification: NotificationFeedRecord,
  ): Promise<AgentRequestFormModel | null> {
    const parsed = ParseAgentRequestConfig(notification.ResourceConfiguration, notification.ResourceRecordID);
    const driverLower = (notification.CardDriverClass ?? '').trim().toLowerCase();
    const isAgentDriver =
      driverLower === 'agentrequest' || driverLower === 'agentrequestnotificationcard';
    const requestId = parsed.RequestID ?? (isAgentDriver ? notification.ResourceRecordID : null);
    if (!requestId) {
      return null;
    }

    const rv = new RunView(resolveRunViewProvider(this.provider));
    const result = await rv.RunView<MJAIAgentRequestEntity>(
      {
        EntityName: 'MJ: AI Agent Requests',
        ExtraFilter: `ID='${EscapeSQLString(requestId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      this.provider.CurrentUser,
    );
    if (!result.Success || result.Results.length === 0) {
      return null;
    }
    const req = result.Results[0];
    return BuildAgentRequestFormModel({
      RequestID: req.ID,
      AgentName: req.Agent ?? notification.SourceAgentName ?? 'AI Agent',
      RequestText: req.Request,
      Status: req.Status,
      ResponseSchema: req.ResponseSchema,
      Response: req.Response,
      ResponseData: req.ResponseData,
      ExpiresAt: req.ExpiresAt,
      ResponseByName: req.ResponseByUser,
      RespondedAt: req.RespondedAt,
      ConversationID: parsed.ConversationID ?? null,
      AllowReassign: false,
    });
  }

  public async SubmitAgentRequestResponse(
    requestId: string,
    status: 'Approved' | 'Rejected' | 'Responded',
    response: string,
    responseData: Record<string, unknown>,
  ): Promise<AgentRequestSubmitResult> {
    const entity = await this.provider.GetEntityObject<MJAIAgentRequestEntity>(
      'MJ: AI Agent Requests',
      this.provider.CurrentUser,
    );
    const loaded = await entity.Load(requestId);
    if (!loaded) {
      return { Success: false, ErrorMessage: 'Agent request could not be found or accessed.' };
    }
    if (entity.Status !== 'Requested') {
      return {
        Success: false,
        ErrorMessage: `This request was already marked ${entity.Status}.`,
      };
    }
    const callerId = this.provider.CurrentUser?.ID;
    if (entity.RequestForUserID && callerId && !UUIDsEqual(entity.RequestForUserID, callerId)) {
      return {
        Success: false,
        ErrorMessage: 'This agent request is assigned to another user.',
      };
    }

    entity.Status = status;
    entity.Response = response.trim() || status;
    if (Object.keys(responseData).length > 0) {
      entity.ResponseData = JSON.stringify(responseData);
    }
    entity.RespondedAt = new Date();
    if (this.provider.CurrentUser?.ID) {
      entity.ResponseByUserID = this.provider.CurrentUser.ID;
    }

    const saved = await entity.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage: entity.LatestResult?.CompleteMessage ?? 'Failed to save your response.',
      };
    }
    return { Success: true };
  }
}
