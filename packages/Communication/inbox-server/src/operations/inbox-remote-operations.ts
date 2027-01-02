import { UUIDMap } from '@memberjunction/global';
import type { ChannelSubscriptionConfig } from '@memberjunction/inbox-core';
import { StripSenderCandidatesFromMetadataJSON } from '../front-door/front-door-context.js';
import { ResolveEffectiveInboxCachePolicy } from '../registries/base-channel-provider.js';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseRemotableOperation,
  ProjectEntityValueRowsForUser,
  ProjectEntityValuesForUser,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  InboxArchiveOrSnoozeOperation,
  InboxAttachToRecordOperation,
  InboxCancelUndoOutboxOperation,
  InboxDiscardDraftOperation,
  InboxDraftReplyOperation,
  InboxGetAgentSlotContributionsOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetNotificationOperation,
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListFeedOperation,
  InboxListRulesOperation,
  InboxListSnapshotsForRecordOperation,
  InboxListThreadsOperation,
  InboxMarkReadOperation,
  InboxPreviewAudienceOperation,
  InboxPreviewNotificationEmailOperation,
  InboxPreviewPromotionOperation,
  InboxReplyToThreadOperation,
  InboxResolveEntityHovercardOperation,
  InboxSaveGovernancePolicyOperation,
  InboxSaveRuleOperation,
  InboxSearchOperation,
  InboxSendDraftOperation,
  InboxSendMessageOperation,
  InboxSendTestNotificationEmailOperation,
  InboxSetStarredOperation,
  InboxSubmitLinkFeedbackOperation,
  InboxSyncAccountOperation,
  InboxUpdateDraftOperation,
  type InboxArchiveOrSnoozeInput,
  type InboxAttachToRecordInput,
  type InboxAttachToRecordOutput,
  type InboxCalendarRsvpResponseInput,
  type InboxCancelUndoOutboxInput,
  type InboxComposeTargetInput,
  type InboxDiscardDraftInput,
  type InboxDraftReplyInput,
  type InboxDraftReplyOutput,
  type InboxGetAgentSlotContributionsInput,
  type InboxGetAgentSlotContributionsOutput,
  type InboxGetEffectiveGovernancePolicyInput,
  type InboxGetEffectiveGovernancePolicyOutput,
  type InboxGetNotificationInput,
  type InboxGetNotificationOutput,
  type InboxGetThreadInput,
  type InboxGetThreadOutput,
  type InboxListChannelsInput,
  type InboxListChannelsOutput,
  type InboxListFeedInput,
  type InboxListFeedOutput,
  type InboxListRulesInput,
  type InboxListRulesOutput,
  type InboxListSnapshotsForRecordInput,
  type InboxListSnapshotsForRecordOutput,
  type InboxListThreadsInput,
  type InboxListThreadsOutput,
  type InboxMarkReadInput,
  type InboxPreviewAudienceInput,
  type InboxPreviewAudienceOutput,
  type InboxPreviewNotificationEmailInput,
  type InboxPreviewNotificationEmailOutput,
  type InboxPreviewPromotionInput,
  type InboxPreviewPromotionOutput,
  type InboxReplyToThreadInput,
  type InboxResolveEntityHovercardInput,
  type InboxResolveEntityHovercardOutput,
  type InboxSaveGovernancePolicyInput,
  type InboxSaveGovernancePolicyOutput,
  type InboxSaveRuleInput,
  type InboxSaveRuleOutput,
  type InboxSearchInput,
  type InboxSendDraftInput,
  type InboxSendMessageInput,
  type InboxSendMessageOutput,
  type InboxSendTestNotificationEmailInput,
  type InboxSendTestNotificationEmailOutput,
  type InboxSetStarredInput,
  type InboxSimpleActionOutput,
  type InboxSubmitLinkFeedbackInput,
  type InboxSyncAccountInput,
  type InboxSyncAccountOutput,
  type InboxUpdateDraftInput,
  type InboxUpdateDraftOutput,
  type MJInboxGovernancePolicyEntity,
  type MJInboxMessageEntity,
  type MJInboxRuleEntity,
} from '@memberjunction/core-entities';
import { LoadAndResolveEffectiveInboxPolicy } from '../governance/governance-policy-engine.js';
import type { RedactionSpan } from '../promotion/promotion-service.js';
import type { InboxUISlotName } from '../registries/base-agent-extension.js';
import type {
  InboxCalendarRsvpResponse,
  InboxComposeTarget,
  ProviderActionParamValue,
  ProviderActionSemanticAlias,
} from '../registries/base-channel-provider.js';
import { IsAccountCoveredByOrgBackgroundSync, MAX_BACKGROUND_SYNC_INTERVAL_MINUTES } from '../engine/inbox-background-sync-policy.js';
import { InboxService, ParseAndValidateSnoozeUntil } from '../engine/inbox-service.js';
import type { InboxProposedRuleSpec } from '../engine/inbox-triage-workflow-helpers.js';
import { UnifiedFeedService } from '../feed/unified-feed-service.js';

let cachedSharedInboxService: InboxService | null = null;
let cachedSharedUnifiedFeedService: UnifiedFeedService | null = null;

/**
 * Lazily construct the shared `InboxService` so module import succeeds cleanly before
 * environment configuration finishes; fails closed on first operation call if `INBOX_HMAC_SECRET` is unset.
 */
export function GetSharedInboxService(): InboxService {
  return getSharedInboxService();
}

export function GetSharedUnifiedFeedService(): UnifiedFeedService {
  if (!cachedSharedUnifiedFeedService) {
    cachedSharedUnifiedFeedService = new UnifiedFeedService(getSharedInboxService());
  }
  return cachedSharedUnifiedFeedService;
}

function getSharedInboxService(): InboxService {
  if (!cachedSharedInboxService) {
    cachedSharedInboxService = new InboxService();
  }
  return cachedSharedInboxService;
}

function parseJsonValue(raw: string | undefined): unknown {
  if (!raw) return undefined;
  return JSON.parse(raw) as unknown;
}

/**
 * Strictly parse a JSON array of redaction span objects.
 * Fails closed on invalid JSON, non-arrays, or arrays containing non-object entries
 * so unredacted text can NEVER be silently published as a Shared Snapshot (F-4).
 */
function parseRedactionSpans(
  raw: string | undefined,
  fieldLabel: string,
): { Ok: true; Spans: RedactionSpan[] } | { Ok: false; Error: string } {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { Ok: true, Spans: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { Ok: false, Error: `${fieldLabel} is not valid JSON.` };
  }
  if (!Array.isArray(parsed)) {
    return { Ok: false, Error: `${fieldLabel} must be a JSON array of redaction span objects.` };
  }
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { Ok: false, Error: `${fieldLabel}[${i}] must be a redaction span object.` };
    }
  }
  return { Ok: true, Spans: parsed as RedactionSpan[] };
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListChannels')
export class InboxListChannelsServerOperation extends InboxListChannelsOperation {
  protected async InternalExecute(
    input: InboxListChannelsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListChannelsOutput> {
    const service = getSharedInboxService();
    const data = await service.ListChannels(provider, user, Boolean(input.IncludeInactive));
    const enrichedChannelTypes = data.ChannelTypes.map((c) => {
      // fls-guard: loaded as the caller; width follows its user
      const row = { ...c.GetAll() };
      const liveReactionCaps = service.ResolveChannelTypeReactionCapabilities(c);
      const liveDriverCaps = service.ResolveProviderCapabilitiesForDriver(c.DriverClass);
      let parsedCaps: Record<string, unknown> = {};
      if (typeof row['CapabilitiesJSON'] === 'string' && row['CapabilitiesJSON'].trim()) {
        try {
          const parsed: unknown = JSON.parse(row['CapabilitiesJSON']);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedCaps = { ...(parsed as Record<string, unknown>) };
          }
        } catch {
          parsedCaps = {};
        }
      }
      const effectiveCachePolicy = ResolveEffectiveInboxCachePolicy({
        ChannelType: c,
        ChannelRegistry: service.ChannelRegistry,
      });
      if (liveDriverCaps) {
        parsedCaps = {
          ...parsedCaps,
          ...liveDriverCaps,
        };
      }
      parsedCaps['CachePolicy'] = effectiveCachePolicy;
      parsedCaps['SupportsReactions'] = liveReactionCaps.Default.Supported;
      parsedCaps['ReactionCapabilities'] = liveReactionCaps.Default;
      parsedCaps['ReactionCapabilitiesByChannel'] = liveReactionCaps.ByChannel;
      row['CapabilitiesJSON'] = JSON.stringify(parsedCaps);
      return row;
    });
    const [maxSyncLookbackDays, orgBgPolicy] = await Promise.all([
      service.ResolveMaxSyncLookbackDays(provider, user),
      service.ResolveOrgBackgroundSyncPolicy(provider, user),
    ]);
    const driverByChannelTypeId = new UUIDMap<string>();
    for (const c of data.ChannelTypes) {
      if (c.ID && c.DriverClass) driverByChannelTypeId.Set(c.ID, c.DriverClass);
    }
    return {
      ChannelTypesJSON: JSON.stringify(enrichedChannelTypes),
      AccountsJSON: JSON.stringify(
        data.Accounts.map((a) => {
          // fls-guard: loaded as the caller; width follows its user; server-internal lease tokens excluded (H04)
          const raw = { ...a.GetAll() } as Record<string, unknown>;
          delete raw['SyncLeaseOwner'];
          delete raw['SyncLeaseExpiresAt'];
          delete raw['ReauthEpisodeID'];
          delete raw['ReauthNotificationClaimExpiresAt'];
          const acctDriver = a.ChannelTypeID ? driverByChannelTypeId.Get(a.ChannelTypeID) : undefined;
          const acctCovered = IsAccountCoveredByOrgBackgroundSync(a.ID, acctDriver, orgBgPolicy);
          return {
            ...raw,
            MaxSyncLookbackDays: maxSyncLookbackDays,
            BackgroundSyncDefaultIntervalMinutes: orgBgPolicy.DefaultIntervalMinutes,
            BackgroundSyncMinIntervalMinutes: orgBgPolicy.MinIntervalMinutes,
            BackgroundSyncAllowUserOverride: orgBgPolicy.AllowUserOverride,
            BackgroundSyncJobEnabled: acctCovered,
          };
        }),
      ),
      // fls-guard: loaded as the caller; width follows its user
      ConnectedAccountsJSON: JSON.stringify(data.ConnectedAccounts.map((u) => u.GetAll())),
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SyncAccount')
export class InboxSyncAccountServerOperation extends InboxSyncAccountOperation {
  protected async InternalExecute(
    input: InboxSyncAccountInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSyncAccountOutput> {
    const res = await getSharedInboxService().SyncAccount(
      provider,
      user,
      input.AccountID,
      Boolean(input.ForceFullSync),
      input.Automatic ? { Mode: 'auto_foreground' } : undefined,
    );
    return { ...res, AccountID: input.AccountID };
  }
}

/** Extended input for `Inbox.ListThreads` allowing attachment filtering & atomic view-count piggybacking in one round-trip. */
export interface InboxListThreadsInputWithCounts extends InboxListThreadsInput {
  HasAttachmentsOnly?: boolean;
  IncludeViewCounts?: boolean;
  IncludeAgentAccounts?: boolean;
}

/** Extended output for `Inbox.ListThreads` carrying authoritative independent per-view counts. */
export interface InboxListThreadsOutputWithCounts extends InboxListThreadsOutput {
  ViewCountsJSON?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListThreads')
export class InboxListThreadsServerOperation extends InboxListThreadsOperation {
  protected async InternalExecute(
    input: InboxListThreadsInputWithCounts,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListThreadsOutputWithCounts> {
    const res = await getSharedInboxService().ListThreads(provider, user, input);
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const safeRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, user) ?? rawRows;
    return {
      ThreadsJSON: JSON.stringify(safeRows),
      ThreadSummariesJSON: JSON.stringify(res.ThreadSummaries),
      TotalCount: res.TotalCount,
      ...(res.ViewCounts ? { ViewCountsJSON: JSON.stringify(res.ViewCounts) } : {}),
    };
  }
}

export interface InboxGetViewCountsInput {
  AccountID?: string;
  ChannelTypeID?: string;
  IncludeInactiveAccounts?: boolean;
  IncludeAgentAccounts?: boolean;
}

export interface InboxGetViewCountsOutput {
  Success: boolean;
  ViewCountsJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetViewCounts')
export class InboxGetViewCountsServerOperation extends BaseRemotableOperation<
  InboxGetViewCountsInput,
  InboxGetViewCountsOutput
> {
  public readonly OperationKey = 'Inbox.GetViewCounts';

  protected override async InternalExecute(
    input: InboxGetViewCountsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetViewCountsOutput> {
    const counts = await getSharedInboxService().GetViewCounts(provider, user, {
      AccountID: input.AccountID,
      ChannelTypeID: input.ChannelTypeID,
      IncludeInactiveAccounts: input.IncludeInactiveAccounts,
      IncludeAgentAccounts: input.IncludeAgentAccounts,
    });
    return {
      Success: true,
      ViewCountsJSON: JSON.stringify(counts),
    };
  }
}

/** Typed extension of {@link InboxGetThreadOutput} carrying optional deterministic Front Door context, authoritative caller-visible audience recipients (R5-L2), and resolved custom channel/chat icon URLs. */
export interface InboxGetThreadOutputWithAudience extends InboxGetThreadOutput {
  FrontDoorContextJSON?: string;
  AudienceRecipientsJSON?: string;
  ReactionCapabilitiesJSON?: string;
  ChannelIconUrl?: string | null;
  ThreadAvatarUrl?: string | null;
}

/** Typed extension of {@link InboxPreviewAudienceInput} carrying an optional caller-owned draft ID (R5-L2). */
export interface InboxPreviewAudienceInputWithDraft extends InboxPreviewAudienceInput {
  DraftMessageID?: string | null;
}

function validateRemoteBooleanParam(
  raw: unknown,
  fieldName: string,
): { Ok: true; Value?: boolean } | { Ok: false; Error: string } {
  if (raw === undefined) {
    return { Ok: true, Value: undefined };
  }
  if (typeof raw === 'boolean') {
    return { Ok: true, Value: raw };
  }
  return { Ok: false, Error: `${fieldName} must be a boolean value.` };
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetThread')
export class InboxGetThreadServerOperation extends InboxGetThreadOperation {
  protected async InternalExecute(
    input: InboxGetThreadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetThreadOutputWithAudience> {
    // Return deterministic FrontDoorContext alongside the primary thread payload in one roundtrip (R2-L1).
    const res = await getSharedInboxService().GetThread(provider, user, input.ThreadID, undefined, { IncludeFrontDoorContext: true });
    if (!res.Thread) return { Found: false };
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    const messageEntity = provider.EntityByName('MJ: Inbox Messages');
    const linkEntity = provider.EntityByName('MJ: Inbox Entity Links');
    // fls-guard: projected for the caller via ProjectEntityValuesForUser immediately below
    const rawThread = res.Thread.GetAll();
    const rawMessages = res.Messages.map((m) => {
      // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below and senderCandidates stripped
      const row = { ...m.GetAll() };
      if (typeof row['MetadataJSON'] === 'string') {
        row['MetadataJSON'] = StripSenderCandidatesFromMetadataJSON(row['MetadataJSON']);
      }
      return row;
    });
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawLinks = res.Links.map((l) => l.GetAll());
    return {
      Found: true,
      ThreadJSON: JSON.stringify(ProjectEntityValuesForUser(provider, threadEntity, rawThread, user) ?? rawThread),
      MessagesJSON: JSON.stringify(ProjectEntityValueRowsForUser(provider, messageEntity, rawMessages, user) ?? rawMessages),
      LinksJSON: JSON.stringify(ProjectEntityValueRowsForUser(provider, linkEntity, rawLinks, user) ?? rawLinks),
      ReanchoredLinksJSON: JSON.stringify(res.ReanchoredLinks),
      TagsJSON: JSON.stringify(res.Tags),
      AudienceHash: res.AudienceHash ?? undefined,
      ...(res.ReactionCapabilities
        ? { ReactionCapabilitiesJSON: JSON.stringify(res.ReactionCapabilities) }
        : {}),
      ...(res.AudienceRecipients && res.AudienceRecipients.length > 0
        ? { AudienceRecipientsJSON: JSON.stringify(res.AudienceRecipients) }
        : {}),
      ...(res.FrontDoorContext ? { FrontDoorContextJSON: JSON.stringify(res.FrontDoorContext) } : {}),
      ...(res.ChannelIconUrl ? { ChannelIconUrl: res.ChannelIconUrl } : {}),
      ...(res.ThreadAvatarUrl ? { ThreadAvatarUrl: res.ThreadAvatarUrl } : {}),
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.Search')
export class InboxSearchServerOperation extends InboxSearchOperation {
  protected async InternalExecute(
    input: InboxSearchInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListThreadsOutput> {
    const res = await getSharedInboxService().Search(provider, user, input);
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const safeRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, user) ?? rawRows;
    return {
      ThreadsJSON: JSON.stringify(safeRows),
      ThreadSummariesJSON: JSON.stringify(res.ThreadSummaries),
      TotalCount: res.TotalCount,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.PreviewAudience')
export class InboxPreviewAudienceServerOperation extends InboxPreviewAudienceOperation {
  protected async InternalExecute(
    input: InboxPreviewAudienceInputWithDraft,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxPreviewAudienceOutput> {
    const composeTargetRes = normalizeComposeTargetInput(input.ComposeTarget);
    if (composeTargetRes.Ok === false) {
      return { Success: false, RecipientsJSON: '[]', HasExternalRecipient: false, ErrorMessage: composeTargetRes.Error };
    }
    let parsedRecipients: unknown;
    try {
      parsedRecipients =
        input.RecipientsJSON && input.RecipientsJSON.trim()
          ? parseJsonValue(input.RecipientsJSON)
          : undefined;
    } catch {
      return { Success: false, RecipientsJSON: '[]', HasExternalRecipient: false, ErrorMessage: 'RecipientsJSON is not valid JSON.' };
    }
    const kind = normalizeMessageKind(input.MessageKind);
    const res = await getSharedInboxService().PreviewAudience(provider, user, {
      AccountID: input.AccountID,
      ThreadID: input.ThreadID,
      DraftMessageID: input.DraftMessageID,
      MessageKind: kind,
      Recipients: parsedRecipients,
      ComposeTarget: composeTargetRes.Target,
    });
    return {
      Success: res.Success,
      RecipientsJSON: JSON.stringify(res.Recipients),
      HasExternalRecipient: res.HasExternalRecipient,
      AudienceHash: res.AudienceHash,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SendMessage')
export class InboxSendMessageServerOperation extends InboxSendMessageOperation {
  protected async InternalExecute(
    input: InboxSendMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSendMessageOutput> {
    const composeTargetRes = normalizeComposeTargetInput(input.ComposeTarget);
    if (composeTargetRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: composeTargetRes.Error };
    }
    let parsedRecipients: unknown;
    try {
      parsedRecipients =
        input.RecipientsJSON && input.RecipientsJSON.trim()
          ? parseJsonValue(input.RecipientsJSON)
          : undefined;
    } catch {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'RecipientsJSON is not valid JSON.' };
    }
    let parsedAttachments: unknown;
    try {
      parsedAttachments =
        input.AttachmentsJSON && input.AttachmentsJSON.trim()
          ? parseJsonValue(input.AttachmentsJSON)
          : undefined;
    } catch {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'AttachmentsJSON is not valid JSON.' };
    }
    const ackRes = validateRemoteBooleanParam(input.ExternalAcknowledged, 'ExternalAcknowledged');
    if (ackRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: ackRes.Error };
    }
    if (
      input.ExpectedAudienceHash !== undefined &&
      input.ExpectedAudienceHash !== null &&
      typeof input.ExpectedAudienceHash !== 'string'
    ) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'ExpectedAudienceHash must be a string.' };
    }
    return await getSharedInboxService().SendOrReply(provider, user, {
      AccountID: input.AccountID,
      MessageKind: 'Original',
      Recipients: parsedRecipients,
      Subject: input.Subject,
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      Attachments: parsedAttachments,
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: ackRes.Value,
      ComposeTarget: composeTargetRes.Target,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ReplyToThread')
export class InboxReplyToThreadServerOperation extends InboxReplyToThreadOperation {
  protected async InternalExecute(
    input: InboxReplyToThreadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSendMessageOutput> {
    const calendarRes = normalizeCalendarResponseInput(input.CalendarResponse);
    if (calendarRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: calendarRes.Error };
    }
    let parsedRecipients: unknown;
    try {
      parsedRecipients =
        input.RecipientsJSON && input.RecipientsJSON.trim()
          ? parseJsonValue(input.RecipientsJSON)
          : undefined;
    } catch {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'RecipientsJSON is not valid JSON.' };
    }
    let parsedAttachments: unknown;
    try {
      parsedAttachments =
        input.AttachmentsJSON && input.AttachmentsJSON.trim()
          ? parseJsonValue(input.AttachmentsJSON)
          : undefined;
    } catch {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'AttachmentsJSON is not valid JSON.' };
    }
    const ackRes = validateRemoteBooleanParam(input.ExternalAcknowledged, 'ExternalAcknowledged');
    if (ackRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: ackRes.Error };
    }
    if (
      input.ExpectedAudienceHash !== undefined &&
      input.ExpectedAudienceHash !== null &&
      typeof input.ExpectedAudienceHash !== 'string'
    ) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'ExpectedAudienceHash must be a string.' };
    }
    const kind = normalizeMessageKind(input.MessageKind);
    return await getSharedInboxService().SendOrReply(provider, user, {
      ThreadID: input.ThreadID,
      MessageKind: kind,
      Recipients: parsedRecipients,
      Subject: input.Subject ?? '',
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      Attachments: parsedAttachments,
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: ackRes.Value,
      CalendarResponse: calendarRes.Response,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SendDraft')
export class InboxSendDraftServerOperation extends InboxSendDraftOperation {
  protected async InternalExecute(
    input: InboxSendDraftInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSendMessageOutput> {
    const calendarRes = normalizeCalendarResponseInput(input.CalendarResponse);
    if (calendarRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: calendarRes.Error };
    }
    let parsedRecipients: unknown;
    try {
      parsedRecipients =
        input.RecipientsJSON && input.RecipientsJSON.trim()
          ? parseJsonValue(input.RecipientsJSON)
          : undefined;
    } catch {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'RecipientsJSON is not valid JSON.' };
    }
    let parsedAttachments: unknown;
    if (input.AttachmentsJSON !== undefined) {
      if (!input.AttachmentsJSON.trim()) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'AttachmentsJSON must be a JSON array when provided.' };
      }
      try {
        parsedAttachments = parseJsonValue(input.AttachmentsJSON);
      } catch {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'AttachmentsJSON is not valid JSON.' };
      }
    }
    let messageKind: MJInboxMessageEntity['MessageKind'] | undefined;
    if (input.MessageKind !== undefined) {
      if (
        input.MessageKind !== 'Original' &&
        input.MessageKind !== 'Reply' &&
        input.MessageKind !== 'Reply All' &&
        input.MessageKind !== 'Forward'
      ) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: `Unsupported MessageKind '${input.MessageKind}' for Inbox.SendDraft.`,
        };
      }
      messageKind = input.MessageKind;
    }
    const ackRes = validateRemoteBooleanParam(input.ExternalAcknowledged, 'ExternalAcknowledged');
    if (ackRes.Ok === false) {
      return { Success: false, OutboxState: 'None', ErrorMessage: ackRes.Error };
    }
    if (
      input.ExpectedAudienceHash !== undefined &&
      input.ExpectedAudienceHash !== null &&
      typeof input.ExpectedAudienceHash !== 'string'
    ) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'ExpectedAudienceHash must be a string.' };
    }
    return await getSharedInboxService().SendDraft(provider, user, input.MessageID, {
      Subject: input.Subject,
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      Recipients: parsedRecipients,
      Attachments: parsedAttachments,
      MessageKind: messageKind,
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: ackRes.Value,
      CalendarResponse: calendarRes.Response ?? undefined,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.UpdateDraft')
export class InboxUpdateDraftServerOperation extends InboxUpdateDraftOperation {
  protected async InternalExecute(
    input: InboxUpdateDraftInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxUpdateDraftOutput> {
    let parsedRecipients: unknown;
    try {
      parsedRecipients =
        input.RecipientsJSON && input.RecipientsJSON.trim()
          ? parseJsonValue(input.RecipientsJSON)
          : undefined;
    } catch {
      return { Success: false, ErrorMessage: 'RecipientsJSON is not valid JSON.' };
    }
    return await getSharedInboxService().UpdateDraft(provider, user, input.MessageID, {
      Subject: input.Subject,
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      Recipients: parsedRecipients,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.DiscardDraft')
export class InboxDiscardDraftServerOperation extends InboxDiscardDraftOperation {
  protected async InternalExecute(
    input: InboxDiscardDraftInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return await getSharedInboxService().DiscardDraft(provider, user, input.MessageID);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListSnapshotsForRecord')
export class InboxListSnapshotsForRecordServerOperation extends InboxListSnapshotsForRecordOperation {
  protected async InternalExecute(
    input: InboxListSnapshotsForRecordInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListSnapshotsForRecordOutput> {
    const res = await getSharedInboxService().ListSnapshotsForRecord(
      provider,
      user,
      input.TargetEntityID,
      input.TargetRecordID,
    );
    return {
      Allowed: res.Allowed,
      SnapshotsJSON: JSON.stringify(res.Snapshots),
      Reason: res.Reason,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.CancelUndoOutbox')
export class InboxCancelUndoOutboxServerOperation extends InboxCancelUndoOutboxOperation {
  protected async InternalExecute(
    input: InboxCancelUndoOutboxInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return await getSharedInboxService().CancelUndoOutbox(provider, user, input.MessageID);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.MarkRead')
export class InboxMarkReadServerOperation extends InboxMarkReadOperation {
  protected async InternalExecute(
    input: InboxMarkReadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return await getSharedInboxService().UpdateAccessibleThread(provider, user, input.ThreadID, {
      IsRead: input.IsRead,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SetStarred')
export class InboxSetStarredServerOperation extends InboxSetStarredOperation {
  protected async InternalExecute(
    input: InboxSetStarredInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return await getSharedInboxService().UpdateAccessibleThread(provider, user, input.ThreadID, {
      IsStarred: Boolean(input.IsStarred),
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ArchiveOrSnooze')
export class InboxArchiveOrSnoozeServerOperation extends InboxArchiveOrSnoozeOperation {
  protected async InternalExecute(
    input: InboxArchiveOrSnoozeInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    const service = getSharedInboxService();
    if (input.Operation === 'Archive') {
      const capCheck = await service.CanArchiveThread(provider, user, input.ThreadID);
      if (!capCheck.Allowed) {
        return { Success: false, ErrorMessage: capCheck.ErrorMessage ?? 'Archiving is not supported by this channel.' };
      }
      return await service.UpdateAccessibleThread(provider, user, input.ThreadID, {
        Status: 'Archived',
        IsArchived: true,
        SnoozedUntil: null,
      });
    }
    if (input.Operation === 'Delete') {
      return await service.DeleteThread(provider, user, input.ThreadID);
    }
    if (input.Operation === 'Restore') {
      return await service.RestoreThread(provider, user, input.ThreadID);
    }
    if (input.Operation === 'PermanentDelete') {
      return await service.PermanentDeleteThread(provider, user, input.ThreadID);
    }
    if (input.Operation === 'Snooze') {
      const validation = ParseAndValidateSnoozeUntil(input.SnoozedUntil);
      if (!validation.Success || !validation.Date) {
        return { Success: false, ErrorMessage: validation.ErrorMessage ?? 'Invalid SnoozedUntil timestamp.' };
      }
      return await service.UpdateAccessibleThread(provider, user, input.ThreadID, {
        Status: 'Snoozed',
        IsArchived: false,
        SnoozedUntil: validation.Date,
      });
    }
    return await service.UpdateAccessibleThread(provider, user, input.ThreadID, {
      Status: 'Open',
      IsArchived: false,
      SnoozedUntil: null,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ResolveEntityHovercard')
export class InboxResolveEntityHovercardServerOperation extends InboxResolveEntityHovercardOperation {
  protected async InternalExecute(
    input: InboxResolveEntityHovercardInput & { LinkID?: string },
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxResolveEntityHovercardOutput> {
    const linkId = input.LinkID;
    if (linkId !== undefined && typeof linkId !== 'string') return { Allowed: false };
    const res = await getSharedInboxService().ResolveEntityHovercard(provider, user, input.TargetEntityID, input.TargetRecordID, linkId);
    return {
      Allowed: res.Allowed,
      EntityName: res.EntityName,
      RecordID: res.RecordID,
      DisplayName: res.DisplayName,
      FieldsJSON: res.Fields ? JSON.stringify(res.Fields) : undefined,
      Reason: res.Reason,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SubmitLinkFeedback')
export class InboxSubmitLinkFeedbackServerOperation extends InboxSubmitLinkFeedbackOperation {
  protected async InternalExecute(
    input: InboxSubmitLinkFeedbackInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return getSharedInboxService().SubmitEntityLinkFeedback(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.PreviewPromotion')
export class InboxPreviewPromotionServerOperation extends InboxPreviewPromotionOperation {
  protected async InternalExecute(
    input: InboxPreviewPromotionInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxPreviewPromotionOutput> {
    const bodySpans = parseRedactionSpans(input.RedactionSpansJSON, 'RedactionSpansJSON');
    if (bodySpans.Ok === false) {
      return { Success: false, RedactedText: '', WarningsJSON: '[]', HasBlockingWarnings: true, ErrorMessage: bodySpans.Error };
    }
    const subjectSpans = parseRedactionSpans(input.SubjectRedactionSpansJSON, 'SubjectRedactionSpansJSON');
    if (subjectSpans.Ok === false) {
      return { Success: false, RedactedText: '', WarningsJSON: '[]', HasBlockingWarnings: true, ErrorMessage: subjectSpans.Error };
    }
    const res = await getSharedInboxService().PreviewPromotion(
      provider,
      user,
      input.ThreadID,
      input.MessageID,
      bodySpans.Spans,
      subjectSpans.Spans,
    );
    return {
      Success: res.Success,
      RedactedText: res.RedactedText,
      WarningsJSON: JSON.stringify(res.Warnings),
      HasBlockingWarnings: res.HasBlockingWarnings,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.AttachToRecord')
export class InboxAttachToRecordServerOperation extends InboxAttachToRecordOperation {
  protected async InternalExecute(
    input: InboxAttachToRecordInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxAttachToRecordOutput> {
    const bodySpans = parseRedactionSpans(input.RedactionSpansJSON, 'RedactionSpansJSON');
    if (bodySpans.Ok === false) {
      return { Success: false, ErrorMessage: bodySpans.Error };
    }
    const subjectSpans = parseRedactionSpans(input.SubjectRedactionSpansJSON, 'SubjectRedactionSpansJSON');
    if (subjectSpans.Ok === false) {
      return { Success: false, ErrorMessage: subjectSpans.Error };
    }
    const mode = input.Mode === 'Shared Snapshot' ? 'Shared Snapshot' : 'Private Link';
    return await getSharedInboxService().AttachToRecord(provider, user, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
      TargetEntityID: input.TargetEntityID,
      TargetRecordID: input.TargetRecordID,
      Mode: mode,
      SinkDriverClass: input.SinkDriverClass,
      RedactionSpans: bodySpans.Spans,
      SubjectRedactionSpans: subjectSpans.Spans,
      AcknowledgeWarnings: input.AcknowledgeWarnings,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.DraftReply')
export class InboxDraftReplyServerOperation extends InboxDraftReplyOperation {
  protected async InternalExecute(
    input: InboxDraftReplyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxDraftReplyOutput> {
    const res = await getSharedInboxService().DraftReply(provider, user, {
      ThreadID: input.ThreadID,
      MessageKind: input.MessageKind,
      Instructions: input.Instructions,
      PersistDraft: input.PersistDraft,
    });
    if (!res.Success) {
      return { Success: false, ErrorMessage: res.ErrorMessage };
    }
    return {
      Success: true,
      DraftMessageID: res.DraftMessageID,
      Subject: res.Subject,
      BodyPlainText: res.BodyPlainText,
      CautionsJSON: JSON.stringify(res.Cautions ?? []),
      PromptRunID: res.PromptRunID,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListRules')
export class InboxListRulesServerOperation extends InboxListRulesOperation {
  protected async InternalExecute(
    input: InboxListRulesInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListRulesOutput> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxRuleEntity>(
      {
        EntityName: 'MJ: Inbox Rules',
        ExtraFilter: input.IncludeInactive ? '' : 'IsActive = 1',
        OrderBy: 'Priority ASC, Name ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    // fls-guard: loaded as the caller; width follows its user
    return { RulesJSON: JSON.stringify((res.Success ? res.Results : []).map((r) => r.GetAll())) };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SaveRule')
export class InboxSaveRuleServerOperation extends InboxSaveRuleOperation {
  protected async InternalExecute(
    input: InboxSaveRuleInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSaveRuleOutput> {
    const scope: MJInboxRuleEntity['Scope'] | undefined =
      input.Scope === undefined
        ? undefined
        : input.Scope === 'Org Lock' || input.Scope === 'Org Default'
          ? input.Scope
          : 'User';
    return await getSharedInboxService().SaveRule(provider, user, { ...input, Scope: scope });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetEffectiveGovernancePolicy')
export class InboxGetEffectiveGovernancePolicyServerOperation extends InboxGetEffectiveGovernancePolicyOperation {
  protected async InternalExecute(
    _input: InboxGetEffectiveGovernancePolicyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetEffectiveGovernancePolicyOutput> {
    // Always resolve principal department server-side; ignore client-supplied DepartmentKey.
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    return {
      EffectivePolicyJSON: JSON.stringify(resolved.EffectivePolicy),
      LockedByTierJSON: JSON.stringify(resolved.LockedByTier),
      AppliedPolicyIDsJSON: JSON.stringify(resolved.AppliedPolicyIDs),
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SaveGovernancePolicy')
export class InboxSaveGovernancePolicyServerOperation extends InboxSaveGovernancePolicyOperation {
  protected async InternalExecute(
    input: InboxSaveGovernancePolicyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSaveGovernancePolicyOutput> {
    const scope: MJInboxGovernancePolicyEntity['ScopeLevel'] | undefined =
      input.ScopeLevel === undefined
        ? undefined
        : input.ScopeLevel === 'Organization' || input.ScopeLevel === 'Department' || input.ScopeLevel === 'Role'
          ? input.ScopeLevel
          : 'User';
    const res = await getSharedInboxService().SaveGovernancePolicy(provider, user, { ...input, ScopeLevel: scope });
    return {
      Success: res.Success,
      PolicyID: res.PolicyID,
      EffectivePolicyJSON: res.Resolved ? JSON.stringify(res.Resolved.EffectivePolicy) : undefined,
      LockedByTierJSON: res.Resolved ? JSON.stringify(res.Resolved.LockedByTier) : undefined,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetAgentSlotContributions')
export class InboxGetAgentSlotContributionsServerOperation extends InboxGetAgentSlotContributionsOperation {
  protected async InternalExecute(
    input: InboxGetAgentSlotContributionsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetAgentSlotContributionsOutput> {
    const slot =
      input.SlotName === 'TopBannerSlot' || input.SlotName === 'InlineThreadSlot' || input.SlotName === 'RightRailSlot'
        ? (input.SlotName as InboxUISlotName)
        : undefined;
    const res = await getSharedInboxService().GetAgentSlotContributions(provider, user, input.ThreadID, slot);
    return {
      ContributionsJSON: JSON.stringify(res.Contributions),
      EnabledExtensionCount: res.EnabledExtensionCount,
    };
  }
}

export interface InboxGetAttachmentContentInput {
  MessageID: string;
  AttachmentID: string;
  Variant?: 'full' | 'thumbnail';
}

export interface InboxGetAttachmentContentOutput {
  Success: boolean;
  Name?: string;
  ContentType?: string;
  Base64Content?: string;
  SizeBytes?: number;
  ExternalUrl?: string;
  FallbackReason?: string;
  PreviewConvertedFrom?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetAttachmentContent')
export class InboxGetAttachmentContentServerOperation extends BaseRemotableOperation<
  InboxGetAttachmentContentInput,
  InboxGetAttachmentContentOutput
> {
  public readonly OperationKey = 'Inbox.GetAttachmentContent';

  protected override async InternalExecute(
    input: InboxGetAttachmentContentInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetAttachmentContentOutput> {
    const rawVariant = input.Variant;
    if (rawVariant !== undefined && rawVariant !== 'full' && rawVariant !== 'thumbnail') {
      return { Success: false, ErrorMessage: "Variant must be 'full' or 'thumbnail'." };
    }
    return await getSharedInboxService().GetAttachmentContent(
      provider,
      user,
      input.MessageID,
      input.AttachmentID,
      rawVariant ?? 'full',
    );
  }
}

export interface InboxListAccountFoldersInput {
  AccountID: string;
}

export interface InboxListAccountFoldersOutput {
  Success: boolean;
  FoldersJSON: string;
  IncludedFoldersJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListAccountFolders')
export class InboxListAccountFoldersServerOperation extends BaseRemotableOperation<
  InboxListAccountFoldersInput,
  InboxListAccountFoldersOutput
> {
  public readonly OperationKey = 'Inbox.ListAccountFolders';

  protected override async InternalExecute(
    input: InboxListAccountFoldersInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListAccountFoldersOutput> {
    const res = await getSharedInboxService().ListAccountFolders(provider, user, input.AccountID);
    return {
      Success: res.Success,
      FoldersJSON: JSON.stringify(res.Folders),
      IncludedFoldersJSON: JSON.stringify(res.IncludedFolders),
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxUpdateAccountSyncPolicyInput {
  AccountID: string;
  IncludedFolders?: string[];
  IsActive?: boolean;
  ResetCursor?: boolean;
  SyncTagsToSource?: boolean;
  WriteCorrelationIdToSource?: boolean;
  SyncLookbackDays?: number;
  BackgroundSyncIntervalMinutes?: number | null;
}

export interface InboxUpdateAccountSyncPolicyOutput {
  Success: boolean;
  AccountID: string;
  IsActive?: boolean;
  IncludedFoldersJSON?: string;
  SyncTagsToSource?: boolean;
  WriteCorrelationIdToSource?: boolean;
  SyncLookbackDays?: number;
  MaxSyncLookbackDays?: number;
  BackgroundSyncIntervalMinutes?: number | null;
  BackgroundSyncMinIntervalMinutes?: number;
  BackgroundSyncDefaultIntervalMinutes?: number;
  BackgroundSyncAllowUserOverride?: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.UpdateAccountSyncPolicy')
export class InboxUpdateAccountSyncPolicyServerOperation extends BaseRemotableOperation<
  InboxUpdateAccountSyncPolicyInput,
  InboxUpdateAccountSyncPolicyOutput
> {
  public readonly OperationKey = 'Inbox.UpdateAccountSyncPolicy';

  protected override async InternalExecute(
    input: InboxUpdateAccountSyncPolicyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxUpdateAccountSyncPolicyOutput> {
    if (
      input.SyncLookbackDays !== undefined &&
      (typeof input.SyncLookbackDays !== 'number' || !Number.isFinite(input.SyncLookbackDays) || input.SyncLookbackDays < 1)
    ) {
      return {
        Success: false,
        AccountID: input.AccountID,
        ErrorMessage: 'SyncLookbackDays must be a positive number.',
      };
    }
    if (
      input.BackgroundSyncIntervalMinutes !== undefined &&
      input.BackgroundSyncIntervalMinutes !== null &&
      (typeof input.BackgroundSyncIntervalMinutes !== 'number' ||
        !Number.isInteger(input.BackgroundSyncIntervalMinutes) ||
        input.BackgroundSyncIntervalMinutes < 1 ||
        input.BackgroundSyncIntervalMinutes > MAX_BACKGROUND_SYNC_INTERVAL_MINUTES)
    ) {
      return {
        Success: false,
        AccountID: input.AccountID,
        ErrorMessage: `BackgroundSyncIntervalMinutes must be an integer between 1 and ${MAX_BACKGROUND_SYNC_INTERVAL_MINUTES} or null.`,
      };
    }
    const res = await getSharedInboxService().UpdateAccountSyncPolicy(provider, user, input);
    return {
      Success: res.Success,
      AccountID: res.AccountID,
      IsActive: res.IsActive,
      IncludedFoldersJSON: res.IncludedFolders ? JSON.stringify(res.IncludedFolders) : undefined,
      SyncTagsToSource: res.SyncTagsToSource,
      WriteCorrelationIdToSource: res.WriteCorrelationIdToSource,
      SyncLookbackDays: res.SyncLookbackDays,
      MaxSyncLookbackDays: res.MaxSyncLookbackDays,
      BackgroundSyncIntervalMinutes: res.BackgroundSyncIntervalMinutes,
      BackgroundSyncMinIntervalMinutes: res.BackgroundSyncMinIntervalMinutes,
      BackgroundSyncDefaultIntervalMinutes: res.BackgroundSyncDefaultIntervalMinutes,
      BackgroundSyncAllowUserOverride: res.BackgroundSyncAllowUserOverride,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxSetThreadTagsInput {
  ThreadID: string;
  Tags: string[];
  Mode?: 'add' | 'remove' | 'replace';
}

export interface InboxSetThreadTagsOutput {
  Success: boolean;
  ThreadID: string;
  TagsJSON?: string;
  PropagatedToSource?: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SetThreadTags')
export class InboxSetThreadTagsServerOperation extends BaseRemotableOperation<
  InboxSetThreadTagsInput,
  InboxSetThreadTagsOutput
> {
  public readonly OperationKey = 'Inbox.SetThreadTags';

  protected override async InternalExecute(
    input: InboxSetThreadTagsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSetThreadTagsOutput> {
    const mode: 'add' | 'remove' | 'replace' =
      input.Mode === 'remove' || input.Mode === 'replace' ? input.Mode : 'add';
    const tags = Array.isArray(input.Tags)
      ? input.Tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];
    const res = await getSharedInboxService().SetThreadTags(
      provider,
      user,
      input.ThreadID,
      tags,
      mode,
    );
    return {
      Success: res.Success,
      ThreadID: res.ThreadID,
      TagsJSON: JSON.stringify(res.Tags ?? []),
      PropagatedToSource: res.PropagatedToSource,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxTriageThreadInput {
  ThreadID: string;
}

export interface InboxTriageThreadOutput {
  Success: boolean;
  ThreadID: string;
  Priority?: string | null;
  CategoryID?: string | null;
  CategoryName?: string | null;
  Summary?: string | null;
  NeedsReply?: boolean;
  SuggestedTagsJSON?: string;
  PromptRunID?: string;
  ProvenanceJSON?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.TriageThread')
export class InboxTriageThreadServerOperation extends BaseRemotableOperation<
  InboxTriageThreadInput,
  InboxTriageThreadOutput
> {
  public readonly OperationKey = 'Inbox.TriageThread';

  protected override async InternalExecute(
    input: InboxTriageThreadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxTriageThreadOutput> {
    const res = await getSharedInboxService().TriageThread(provider, user, input.ThreadID);
    return {
      Success: res.Success,
      ThreadID: res.ThreadID,
      Priority: res.Priority ?? null,
      CategoryID: res.CategoryID ?? null,
      CategoryName: res.CategoryName ?? null,
      Summary: res.Summary ?? null,
      NeedsReply: res.NeedsReply,
      SuggestedTagsJSON: JSON.stringify(res.SuggestedTags ?? []),
      PromptRunID: res.PromptRunID,
      ProvenanceJSON: res.Provenance ? JSON.stringify(res.Provenance) : undefined,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GenerateDraftReply')
export class InboxGenerateDraftReplyServerOperation extends BaseRemotableOperation<
  InboxDraftReplyInput,
  InboxDraftReplyOutput
> {
  public readonly OperationKey = 'Inbox.GenerateDraftReply';

  protected override async InternalExecute(
    input: InboxDraftReplyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxDraftReplyOutput> {
    const res = await getSharedInboxService().DraftReply(provider, user, {
      ThreadID: input.ThreadID,
      MessageKind: input.MessageKind,
      Instructions: input.Instructions,
      PersistDraft: input.PersistDraft,
    });
    if (!res.Success) {
      return { Success: false, ErrorMessage: res.ErrorMessage };
    }
    return {
      Success: true,
      DraftMessageID: res.DraftMessageID,
      Subject: res.Subject,
      BodyPlainText: res.BodyPlainText,
      CautionsJSON: JSON.stringify(res.Cautions ?? []),
      PromptRunID: res.PromptRunID,
    };
  }
}

function normalizeMessageKind(raw: string): MJInboxMessageEntity['MessageKind'] {
  switch (raw) {
    case 'Reply':
    case 'Reply All':
    case 'Forward':
    case 'Draft':
      return raw;
    default:
      return 'Original';
  }
}

function normalizeComposeTargetInput(
  target: InboxComposeTargetInput | InboxComposeTarget | undefined,
): { Ok: true; Target: InboxComposeTarget | null } | { Ok: false; Error: string } {
  if (target === undefined || target === null) {
    return { Ok: true, Target: null };
  }
  if (typeof target !== 'object' || Array.isArray(target)) {
    return { Ok: false, Error: 'ComposeTarget must be an object with Source (Email | Slack | Teams | TeamsChannel | GoogleChat).' };
  }
  if (target.Source === 'Email') {
    return { Ok: true, Target: { Source: 'Email' } };
  }
  if (target.Source === 'Slack') {
    if (typeof target.ChannelID !== 'string' || !target.ChannelID.trim()) {
      return { Ok: false, Error: 'Slack ComposeTarget requires a non-empty ChannelID.' };
    }
    return {
      Ok: true,
      Target: {
        Source: 'Slack',
        ChannelID: target.ChannelID.trim(),
        ThreadTs: typeof target.ThreadTs === 'string' && target.ThreadTs.trim() ? target.ThreadTs.trim() : null,
      },
    };
  }
  if (target.Source === 'Teams') {
    if (typeof target.ChatID !== 'string' || !target.ChatID.trim()) {
      return { Ok: false, Error: 'Teams ComposeTarget requires a non-empty ChatID.' };
    }
    return { Ok: true, Target: { Source: 'Teams', ChatID: target.ChatID.trim() } };
  }
  if (target.Source === 'TeamsChannel') {
    if (typeof target.TeamID !== 'string' || !target.TeamID.trim() || typeof target.ChannelID !== 'string' || !target.ChannelID.trim()) {
      return { Ok: false, Error: 'TeamsChannel ComposeTarget requires non-empty TeamID and ChannelID.' };
    }
    return {
      Ok: true,
      Target: { Source: 'TeamsChannel', TeamID: target.TeamID.trim(), ChannelID: target.ChannelID.trim() },
    };
  }
  if (target.Source === 'GoogleChat') {
    const spaceId = typeof target.SpaceID === 'string' ? target.SpaceID.trim() : '';
    if (!spaceId) {
      return { Ok: false, Error: 'GoogleChat ComposeTarget requires a non-empty SpaceID.' };
    }
    const rawThreadId = typeof target.ThreadID === 'string' ? target.ThreadID.trim() : '';
    return {
      Ok: true,
      Target: {
        Source: 'GoogleChat',
        SpaceID: spaceId,
        ThreadID: rawThreadId || null,
      },
    };
  }
  return { Ok: false, Error: 'Unsupported ComposeTarget.Source. Expected Email, Slack, Teams, TeamsChannel, or GoogleChat.' };
}

function normalizeCalendarResponseInput(
  response: InboxCalendarRsvpResponseInput | undefined,
): { Ok: true; Response: InboxCalendarRsvpResponse | null } | { Ok: false; Error: string } {
  if (response === undefined || response === null) {
    return { Ok: true, Response: null };
  }
  if (response === 'Accept' || response === 'TentativelyAccept' || response === 'Decline') {
    return { Ok: true, Response: response };
  }
  return {
    Ok: false,
    Error: `Invalid CalendarResponse '${String(response)}'. Expected 'Accept', 'TentativelyAccept', or 'Decline'.`,
  };
}

export interface InboxToggleMessageReactionInput {
  MessageID: string;
  ReactionType: string;
  Action: 'add' | 'remove';
}

export interface InboxToggleMessageReactionOutput {
  Success: boolean;
  MessageID: string;
  ReactionsJSON?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ToggleMessageReaction')
export class InboxToggleMessageReactionServerOperation extends BaseRemotableOperation<
  InboxToggleMessageReactionInput,
  InboxToggleMessageReactionOutput
> {
  public readonly OperationKey = 'Inbox.ToggleMessageReaction';

  protected override async InternalExecute(
    input: InboxToggleMessageReactionInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxToggleMessageReactionOutput> {
    const res = await getSharedInboxService().ToggleMessageReaction(provider, user, {
      MessageID: input.MessageID,
      ReactionType: input.ReactionType,
      Action: input.Action === 'remove' ? 'remove' : 'add',
    });
    return {
      Success: res.Success,
      MessageID: res.MessageID,
      ReactionsJSON: JSON.stringify(res.Reactions ?? []),
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxRespondToMeetingInviteInput {
  MessageID: string;
  Response: InboxCalendarRsvpResponse;
  Comment?: string;
}

export interface InboxRespondToMeetingInviteOutput {
  Success: boolean;
  MessageID: string;
  MeetingInviteJSON?: string;
  PropagatedToSource?: boolean;
  Warning?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.RespondToMeetingInvite')
export class InboxRespondToMeetingInviteServerOperation extends BaseRemotableOperation<
  InboxRespondToMeetingInviteInput,
  InboxRespondToMeetingInviteOutput
> {
  public readonly OperationKey = 'Inbox.RespondToMeetingInvite';

  protected override async InternalExecute(
    input: InboxRespondToMeetingInviteInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxRespondToMeetingInviteOutput> {
    const calendarRes = normalizeCalendarResponseInput(input.Response);
    if (calendarRes.Ok === false || !calendarRes.Response) {
      return {
        Success: false,
        MessageID: input.MessageID ?? '',
        PropagatedToSource: false,
        ErrorMessage:
          calendarRes.Ok === false
            ? calendarRes.Error
            : "Response is required ('Accept', 'TentativelyAccept', or 'Decline').",
      };
    }
    const res = await getSharedInboxService().RespondToMeetingInvite(provider, user, {
      MessageID: input.MessageID,
      Response: calendarRes.Response,
      Comment: input.Comment,
    });
    return {
      Success: res.Success,
      MessageID: res.MessageID,
      MeetingInviteJSON: res.MeetingInvite ? JSON.stringify(res.MeetingInvite) : undefined,
      PropagatedToSource: res.PropagatedToSource,
      ...(res.Warning ? { Warning: res.Warning } : {}),
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxGetParticipantAvatarInput {
  AccountID: string;
  UserIdentifier: string;
}

export interface InboxGetParticipantAvatarOutput {
  Success: boolean;
  DataUrl: string | null;
  Cached?: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetParticipantAvatar')
export class InboxGetParticipantAvatarServerOperation extends BaseRemotableOperation<
  InboxGetParticipantAvatarInput,
  InboxGetParticipantAvatarOutput
> {
  public readonly OperationKey = 'Inbox.GetParticipantAvatar';

  protected override async InternalExecute(
    input: InboxGetParticipantAvatarInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetParticipantAvatarOutput> {
    return getSharedInboxService().GetParticipantAvatar(provider, user, {
      AccountID: input.AccountID,
      UserIdentifier: input.UserIdentifier,
    });
  }
}

export interface InboxGetPersonProfileInput {
  Email?: string | null;
  DisplayName?: string | null;
  ExternalUserID?: string | null;
  AccountID?: string | null;
  ProviderType?: string | null;
  BypassCache?: boolean;
}

export interface InboxGetPersonProfileOutput {
  Success: boolean;
  ProfileJSON?: string;
  Cached?: boolean;
  Cacheable?: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetPersonProfile')
export class InboxGetPersonProfileServerOperation extends BaseRemotableOperation<
  InboxGetPersonProfileInput,
  InboxGetPersonProfileOutput
> {
  public readonly OperationKey = 'Inbox.GetPersonProfile';

  protected override async InternalExecute(
    input: InboxGetPersonProfileInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetPersonProfileOutput> {
    const res = await getSharedInboxService().GetPersonProfile(provider, user, {
      Email: input.Email,
      DisplayName: input.DisplayName,
      ExternalUserID: input.ExternalUserID,
      AccountID: input.AccountID,
      ProviderType: input.ProviderType,
      BypassCache: Boolean(input.BypassCache),
    });
    return {
      Success: res.Success,
      ProfileJSON: JSON.stringify(res.Profile),
      Cached: res.Cached,
      Cacheable: res.Cacheable,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxSimulateTriagePlanOpInput {
  ProposedRulesJSON?: string;
  ReplaceUserRules?: boolean;
  ProposedSteeringText?: string | null;
  SampleSize?: number;
  IncludeAITriage?: boolean;
}

export interface InboxSimulateTriagePlanOpOutput {
  Success: boolean;
  EvaluatedThreadCount: number;
  ChangedThreadCount: number;
  ThreadsJSON: string;
  WarningsJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SimulateTriagePlan')
export class InboxSimulateTriagePlanServerOperation extends BaseRemotableOperation<
  InboxSimulateTriagePlanOpInput,
  InboxSimulateTriagePlanOpOutput
> {
  public readonly OperationKey = 'Inbox.SimulateTriagePlan';

  protected override async InternalExecute(
    input: InboxSimulateTriagePlanOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimulateTriagePlanOpOutput> {
    const parsedRules = parseProposedRulesJson(input.ProposedRulesJSON);
    if (parsedRules.Ok === false) {
      return {
        Success: false,
        EvaluatedThreadCount: 0,
        ChangedThreadCount: 0,
        ThreadsJSON: '[]',
        WarningsJSON: '[]',
        ErrorMessage: parsedRules.Error,
      };
    }
    const res = await getSharedInboxService().SimulateTriagePlan(provider, user, {
      ProposedRules: parsedRules.Rules,
      ReplaceUserRules: Boolean(input.ReplaceUserRules),
      ProposedSteeringText: input.ProposedSteeringText,
      SampleSize: input.SampleSize,
      IncludeAITriage: Boolean(input.IncludeAITriage),
    });
    return {
      Success: res.Success,
      EvaluatedThreadCount: res.EvaluatedThreadCount,
      ChangedThreadCount: res.ChangedThreadCount,
      ThreadsJSON: JSON.stringify(res.Threads),
      WarningsJSON: JSON.stringify(res.Warnings),
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxApplyTriagePlanOpInput {
  ProposedRulesJSON?: string;
  ReplaceUserRules?: boolean;
  ProposedSteeringText?: string | null;
  Summary?: string;
}

export interface InboxApplyTriagePlanOpOutput {
  Success: boolean;
  PlanRevisionID?: string;
  CreatedRuleIDsJSON: string;
  UpdatedRuleIDsJSON: string;
  UpdatedSteering: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ApplyTriagePlan')
export class InboxApplyTriagePlanServerOperation extends BaseRemotableOperation<
  InboxApplyTriagePlanOpInput,
  InboxApplyTriagePlanOpOutput
> {
  public readonly OperationKey = 'Inbox.ApplyTriagePlan';

  protected override async InternalExecute(
    input: InboxApplyTriagePlanOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxApplyTriagePlanOpOutput> {
    const parsedRules = parseProposedRulesJson(input.ProposedRulesJSON);
    if (parsedRules.Ok === false) {
      return {
        Success: false,
        CreatedRuleIDsJSON: '[]',
        UpdatedRuleIDsJSON: '[]',
        UpdatedSteering: false,
        ErrorMessage: parsedRules.Error,
      };
    }
    const res = await getSharedInboxService().ApplyTriagePlan(provider, user, {
      ProposedRules: parsedRules.Rules,
      ReplaceUserRules: Boolean(input.ReplaceUserRules),
      ProposedSteeringText: input.ProposedSteeringText,
      Summary: input.Summary,
    });
    return {
      Success: res.Success,
      PlanRevisionID: res.PlanRevisionID,
      CreatedRuleIDsJSON: JSON.stringify(res.CreatedRuleIDs),
      UpdatedRuleIDsJSON: JSON.stringify(res.UpdatedRuleIDs),
      UpdatedSteering: res.UpdatedSteering,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxRollbackTriagePlanOpInput {
  RevisionID?: string | null;
}

export interface InboxRollbackTriagePlanOpOutput {
  Success: boolean;
  RolledBackRevisionID?: string;
  DeactivatedRuleIDsJSON: string;
  RestoredRuleIDsJSON: string;
  RestoredSteering: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.RollbackTriagePlan')
export class InboxRollbackTriagePlanServerOperation extends BaseRemotableOperation<
  InboxRollbackTriagePlanOpInput,
  InboxRollbackTriagePlanOpOutput
> {
  public readonly OperationKey = 'Inbox.RollbackTriagePlan';

  protected override async InternalExecute(
    input: InboxRollbackTriagePlanOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxRollbackTriagePlanOpOutput> {
    const res = await getSharedInboxService().RollbackTriagePlan(provider, user, input.RevisionID);
    return {
      Success: res.Success,
      RolledBackRevisionID: res.RolledBackRevisionID,
      DeactivatedRuleIDsJSON: JSON.stringify(res.DeactivatedRuleIDs),
      RestoredRuleIDsJSON: JSON.stringify(res.RestoredRuleIDs),
      RestoredSteering: res.RestoredSteering,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxExplainThreadTriageOpInput {
  ThreadID: string;
}

export interface InboxExplainThreadTriageOpOutput {
  Success: boolean;
  Found: boolean;
  ThreadID: string;
  ProvenanceJSON?: string;
  LockedByTierJSON: string;
  AvailableProviderActionsJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ExplainThreadTriage')
export class InboxExplainThreadTriageServerOperation extends BaseRemotableOperation<
  InboxExplainThreadTriageOpInput,
  InboxExplainThreadTriageOpOutput
> {
  public readonly OperationKey = 'Inbox.ExplainThreadTriage';

  protected override async InternalExecute(
    input: InboxExplainThreadTriageOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxExplainThreadTriageOpOutput> {
    const res = await getSharedInboxService().ExplainThreadTriage(provider, user, input.ThreadID);
    return {
      Success: res.Success,
      Found: res.Found,
      ThreadID: res.ThreadID,
      ProvenanceJSON: res.Provenance ? JSON.stringify(res.Provenance) : undefined,
      LockedByTierJSON: JSON.stringify(res.LockedByTier),
      AvailableProviderActionsJSON: JSON.stringify(res.AvailableProviderActions),
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxExecuteProviderActionOpInput {
  ThreadID: string;
  MessageID?: string | null;
  ActionKey?: string | null;
  SemanticAlias?: ProviderActionSemanticAlias | null;
  ParamsJSON?: string;
  ConfirmedByHuman?: boolean;
}

export interface InboxExecuteProviderActionOpOutput {
  Success: boolean;
  ThreadID: string;
  ActionKey?: string;
  PropagatedToSource: boolean;
  RequiresConfirmation?: boolean;
  UndoTokenJSON?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ExecuteProviderAction')
export class InboxExecuteProviderActionServerOperation extends BaseRemotableOperation<
  InboxExecuteProviderActionOpInput,
  InboxExecuteProviderActionOpOutput
> {
  public readonly OperationKey = 'Inbox.ExecuteProviderAction';

  protected override async InternalExecute(
    input: InboxExecuteProviderActionOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxExecuteProviderActionOpOutput> {
    const parsedParams = parseProviderActionParamsJson(input.ParamsJSON);
    if (parsedParams.Ok === false) {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        ActionKey: input.ActionKey ?? undefined,
        PropagatedToSource: false,
        ErrorMessage: parsedParams.Error,
      };
    }
    const res = await getSharedInboxService().ExecuteProviderAction(provider, user, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
      ActionKey: input.ActionKey,
      SemanticAlias: input.SemanticAlias,
      Params: parsedParams.Params,
      ConfirmedByHuman: Boolean(input.ConfirmedByHuman),
    });
    return {
      Success: res.Success,
      ThreadID: res.ThreadID,
      ActionKey: res.ActionKey,
      PropagatedToSource: res.PropagatedToSource,
      RequiresConfirmation: res.RequiresConfirmation,
      UndoTokenJSON: res.UndoToken ? JSON.stringify(res.UndoToken) : undefined,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxListMessageActionsOpInput {
  ThreadID: string;
  MessageID?: string | null;
}

export interface InboxListMessageActionsOpOutput {
  Success: boolean;
  ThreadID: string;
  OffersJSON: string;
  ErrorCode?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListMessageActions')
export class InboxListMessageActionsServerOperation extends BaseRemotableOperation<
  InboxListMessageActionsOpInput,
  InboxListMessageActionsOpOutput
> {
  public readonly OperationKey = 'Inbox.ListMessageActions';

  protected override async InternalExecute(
    input: InboxListMessageActionsOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListMessageActionsOpOutput> {
    const res = await getSharedInboxService().ListMessageActions(provider, user, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
    });
    return {
      Success: res.Success,
      ThreadID: res.ThreadID,
      OffersJSON: JSON.stringify(res.Offers),
      ErrorCode: res.ErrorCode,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxExecuteMessageActionOpInput {
  ActionKey: string;
  OfferID: string;
  ThreadID: string;
  MessageID?: string | null;
  InputsJSON?: string | null;
}

export interface InboxExecuteMessageActionOpOutput {
  Success: boolean;
  ActionKey: string;
  OfferID: string;
  Message?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
  RefreshConnectedRecords: boolean;
  CreatedLinksJSON: string;
  CreatedRecordEntityName?: string;
  CreatedRecordID?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ExecuteMessageAction')
export class InboxExecuteMessageActionServerOperation extends BaseRemotableOperation<
  InboxExecuteMessageActionOpInput,
  InboxExecuteMessageActionOpOutput
> {
  public readonly OperationKey = 'Inbox.ExecuteMessageAction';

  protected override async InternalExecute(
    input: InboxExecuteMessageActionOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxExecuteMessageActionOpOutput> {
    const parsedInputs = parseMessageActionInputsJson(input.InputsJSON);
    if (parsedInputs.Ok === false) {
      return {
        Success: false,
        ActionKey: input.ActionKey,
        OfferID: input.OfferID,
        ErrorMessage: parsedInputs.Error,
        RefreshConnectedRecords: false,
        CreatedLinksJSON: '[]',
      };
    }

    const res = await getSharedInboxService().ExecuteMessageAction(provider, user, {
      ActionKey: input.ActionKey,
      OfferID: input.OfferID,
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
      Inputs: parsedInputs.Inputs,
    });
    return {
      Success: res.Success,
      ActionKey: res.ActionKey,
      OfferID: res.OfferID,
      Message: res.Message,
      ErrorCode: res.ErrorCode,
      ErrorMessage: res.ErrorMessage,
      RefreshConnectedRecords: Boolean(res.RefreshConnectedRecords),
      CreatedLinksJSON: JSON.stringify(res.CreatedLinks ?? []),
      CreatedRecordEntityName: res.CreatedRecordEntityName,
      CreatedRecordID: res.CreatedRecordID,
    };
  }
}

function parseMessageActionInputsJson(
  raw: string | null | undefined,
): { Ok: true; Inputs: Record<string, unknown> | undefined } | { Ok: false; Error: string } {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { Ok: true, Inputs: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { Ok: false, Error: 'InputsJSON must be a JSON object.' };
    }
    return { Ok: true, Inputs: parsed as Record<string, unknown> };
  } catch {
    return { Ok: false, Error: 'InputsJSON is not valid JSON.' };
  }
}

function parseProposedRulesJson(
  raw: string | undefined,
): { Ok: true; Rules: InboxProposedRuleSpec[] | undefined } | { Ok: false; Error: string } {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { Ok: true, Rules: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { Ok: false, Error: 'ProposedRulesJSON must be a JSON array.' };
    }
    const rules: InboxProposedRuleSpec[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { Ok: false, Error: `ProposedRulesJSON[${i}] must be a rule object.` };
      }
      const rec = item as Record<string, unknown>;
      if (typeof rec['Name'] !== 'string' || typeof rec['ConditionsJSON'] !== 'string' || typeof rec['ActionsJSON'] !== 'string') {
        return {
          Ok: false,
          Error: `ProposedRulesJSON[${i}] requires string Name, ConditionsJSON, and ActionsJSON fields.`,
        };
      }
      rules.push(rec as unknown as InboxProposedRuleSpec);
    }
    return { Ok: true, Rules: rules };
  } catch {
    return { Ok: false, Error: 'ProposedRulesJSON is not valid JSON.' };
  }
}

function parseProviderActionParamsJson(
  raw: string | undefined,
):
  | { Ok: true; Params: Record<string, ProviderActionParamValue | ReadonlyArray<string>> | undefined }
  | { Ok: false; Error: string } {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { Ok: true, Params: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { Ok: false, Error: 'ParamsJSON must be a JSON object.' };
    }
    return {
      Ok: true,
      Params: parsed as Record<string, ProviderActionParamValue | ReadonlyArray<string>>,
    };
  } catch {
    return { Ok: false, Error: 'ParamsJSON is not valid JSON.' };
  }
}


// ============================================================================
// Phase 1 & Phase 2 Front Door, MJ: User Views, and Revocation Remote Ops
// ============================================================================

export interface InboxGetFrontDoorContextInput {
  ThreadID: string;
}

export interface InboxGetFrontDoorContextOutput {
  Found: boolean;
  FrontDoorContextJSON?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetFrontDoorContext')
export class InboxGetFrontDoorContextServerOperation extends BaseRemotableOperation<
  InboxGetFrontDoorContextInput,
  InboxGetFrontDoorContextOutput
> {
  public readonly OperationKey = 'Inbox.GetFrontDoorContext';

  protected override async InternalExecute(
    input: InboxGetFrontDoorContextInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetFrontDoorContextOutput> {
    const res = await getSharedInboxService().GetFrontDoorContext(provider, user, input.ThreadID);
    return {
      Found: res.Found,
      FrontDoorContextJSON: res.FrontDoorContext ? JSON.stringify(res.FrontDoorContext) : undefined,
      ErrorCode: res.ErrorCode,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxConfirmSenderCandidateInput {
  ThreadID: string;
  MessageID?: string;
  EntityID: string;
  RecordID: string;
}

export interface InboxConfirmSenderCandidateOutput {
  Success: boolean;
  LinkID?: string;
  FrontDoorContextJSON?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ConfirmSenderCandidate')
export class InboxConfirmSenderCandidateServerOperation extends BaseRemotableOperation<
  InboxConfirmSenderCandidateInput,
  InboxConfirmSenderCandidateOutput
> {
  public readonly OperationKey = 'Inbox.ConfirmSenderCandidate';

  protected override async InternalExecute(
    input: InboxConfirmSenderCandidateInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxConfirmSenderCandidateOutput> {
    const res = await getSharedInboxService().ConfirmSenderDisambiguation(provider, user, input);
    return {
      Success: res.Success,
      LinkID: res.LinkID,
      FrontDoorContextJSON: res.FrontDoorContext ? JSON.stringify(res.FrontDoorContext) : undefined,
      ErrorCode: res.ErrorCode,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxListUserViewsInput {
  IncludeCustom?: boolean;
}

export interface InboxListUserViewsOutput {
  ViewsJSON: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListUserViews')
export class InboxListUserViewsServerOperation extends BaseRemotableOperation<
  InboxListUserViewsInput,
  InboxListUserViewsOutput
> {
  public readonly OperationKey = 'Inbox.ListUserViews';

  protected override async InternalExecute(
    input: InboxListUserViewsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListUserViewsOutput> {
    const views = await getSharedInboxService().ListInboxUserViews(provider, user);
    const filtered = input?.IncludeCustom === false ? views.filter((v) => v.IsStandard) : views;
    return { ViewsJSON: JSON.stringify(filtered) };
  }
}

export interface InboxListThreadsByUserViewInput {
  UserViewID: string;
  AccountID?: string;
  ChannelTypeID?: string;
  TagName?: string;
  Query?: string;
  StartRow?: number;
  Limit?: number;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListThreadsByUserView')
export class InboxListThreadsByUserViewServerOperation extends BaseRemotableOperation<
  InboxListThreadsByUserViewInput,
  InboxListThreadsOutput
> {
  public readonly OperationKey = 'Inbox.ListThreadsByUserView';

  protected override async InternalExecute(
    input: InboxListThreadsByUserViewInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListThreadsOutput> {
    const res = await getSharedInboxService().ListThreads(provider, user, {
      UserViewID: input.UserViewID,
      AccountID: input.AccountID,
      ChannelTypeID: input.ChannelTypeID,
      TagName: input.TagName,
      Query: input.Query,
      StartRow: input.StartRow,
      Limit: input.Limit,
    });
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const safeRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, user) ?? rawRows;
    return {
      ThreadsJSON: JSON.stringify(safeRows),
      ThreadSummariesJSON: JSON.stringify(res.ThreadSummaries),
      TotalCount: res.TotalCount,
    };
  }
}

export interface InboxSaveUserViewInput {
  ID?: string;
  Name: string;
  Description?: string;
  FilterSpecJSON?: string;
  SmartFilterEnabled?: boolean;
  SmartFilterPrompt?: string;
  SortStateJSON?: string;
  ReplaceUnstructuredFilter?: boolean;
}

export interface InboxSaveUserViewOutput {
  Success: boolean;
  ViewJSON?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SaveUserView')
export class InboxSaveUserViewServerOperation extends BaseRemotableOperation<
  InboxSaveUserViewInput,
  InboxSaveUserViewOutput
> {
  public readonly OperationKey = 'Inbox.SaveUserView';

  protected override async InternalExecute(
    input: InboxSaveUserViewInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSaveUserViewOutput> {
    let parsedFilterSpec;
    if (input.FilterSpecJSON !== undefined) {
      if (!input.FilterSpecJSON || !input.FilterSpecJSON.trim()) {
        return { Success: false, ErrorMessage: 'FilterSpecJSON cannot be empty when supplied.' };
      }
      try {
        const rawParsed: unknown = JSON.parse(input.FilterSpecJSON);
        if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
          return { Success: false, ErrorMessage: 'FilterSpecJSON must parse to a structured { Logic, Filters } object.' };
        }
        parsedFilterSpec = rawParsed;
      } catch {
        return { Success: false, ErrorMessage: 'FilterSpecJSON must be valid JSON.' };
      }
    }
    let parsedSortState;
    if (input.SortStateJSON && input.SortStateJSON.trim()) {
      try {
        parsedSortState = JSON.parse(input.SortStateJSON);
      } catch {
        return { Success: false, ErrorMessage: 'SortStateJSON must be valid JSON.' };
      }
    }
    const res = await getSharedInboxService().SaveInboxUserView(provider, user, {
      ID: input.ID,
      Name: input.Name,
      Description: input.Description,
      FilterSpec: parsedFilterSpec,
      SmartFilterEnabled: input.SmartFilterEnabled,
      SmartFilterPrompt: input.SmartFilterPrompt,
      SortItems: parsedSortState,
      ReplaceUnstructuredFilter: input.ReplaceUnstructuredFilter,
    });
    return {
      Success: res.Success,
      ViewJSON: res.View ? JSON.stringify(res.View) : undefined,
      ErrorMessage: res.ErrorMessage,
    };
  }
}

export interface InboxDeleteUserViewInput {
  UserViewID: string;
}

export interface InboxDeleteUserViewOutput {
  Success: boolean;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.DeleteUserView')
export class InboxDeleteUserViewServerOperation extends BaseRemotableOperation<
  InboxDeleteUserViewInput,
  InboxDeleteUserViewOutput
> {
  public readonly OperationKey = 'Inbox.DeleteUserView';

  protected override async InternalExecute(
    input: InboxDeleteUserViewInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxDeleteUserViewOutput> {
    return getSharedInboxService().DeleteInboxUserView(provider, user, input.UserViewID);
  }
}

export interface InboxNotifySpaceGrantRevokedInput {
  AccountID?: string;
  ThreadID?: string;
  MessageID?: string;
  SourceEntityID?: string;
  SourceRecordID?: string;
  Reason?: string;
}

export interface InboxNotifySpaceGrantRevokedOutput {
  Success: boolean;
  CachesInvalidated: boolean;
  VectorsDeleted: boolean;
  RetractedPersonalGraphEdges: number;
  ExtensionsNotified: number;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.NotifySpaceGrantRevoked')
export class InboxNotifySpaceGrantRevokedServerOperation extends BaseRemotableOperation<
  InboxNotifySpaceGrantRevokedInput,
  InboxNotifySpaceGrantRevokedOutput
> {
  public readonly OperationKey = 'Inbox.NotifySpaceGrantRevoked';

  protected override async Authorize(
    _input: InboxNotifySpaceGrantRevokedInput,
    user: UserInfo,
  ): Promise<boolean> {
    return Boolean(user && user.ID && user.IsActive !== false && user.Type !== 'Guest');
  }

  protected override async InternalExecute(
    input: InboxNotifySpaceGrantRevokedInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxNotifySpaceGrantRevokedOutput> {
    // Client-triggered revocation ONLY invalidates the authenticated caller's own caches and
    // Personal Graph inferred evidence — never allowing an unverified client RPC to delete
    // shared vectors needed by other authorized readers (R1-H18) or target another user's account (L7).
    const isAdmin = Boolean(user.IsOwner || user.Type === 'Owner');
    if (input?.AccountID && !isAdmin) {
      const rv = RunView.FromMetadataProvider(provider);
      const acctRes = await rv.RunView<{ ID: string; UserID?: string }>(
        {
          EntityName: 'MJ: User Connected Accounts',
          ExtraFilter: `ID = '${EscapeSQLString(input.AccountID)}' AND UserID = '${EscapeSQLString(user.ID)}'`,
          Fields: ['ID', 'UserID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      const matchedAcct = acctRes.Success ? acctRes.Results?.[0] : undefined;
      if (!matchedAcct || !matchedAcct.UserID || !UUIDsEqual(matchedAcct.UserID, user.ID)) {
        throw new Error('Connected account does not exist or you do not have access to it');
      }
    }
    return getSharedInboxService().HandleSpaceGrantRevoked(provider, user, {
      ...input,
      RevokedRoleID: undefined,
      AllowGlobalVectorDelete: false,
    });
  }
}

export interface InboxSearchRecipientsInput {
  AccountID: string;
  Query: string;
  Limit?: number;
}

export interface InboxSearchRecipientsOutput {
  Success: boolean;
  CandidatesJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SearchRecipients')
export class InboxSearchRecipientsServerOperation extends BaseRemotableOperation<
  InboxSearchRecipientsInput,
  InboxSearchRecipientsOutput
> {
  public readonly OperationKey = 'Inbox.SearchRecipients';

  protected override async InternalExecute(
    input: InboxSearchRecipientsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSearchRecipientsOutput> {
    const res = await getSharedInboxService().SearchRecipients(provider, user, {
      AccountID: input.AccountID,
      Query: input.Query,
      Limit: input.Limit,
    });
    return {
      Success: res.Success,
      CandidatesJSON: JSON.stringify(res.Candidates),
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
}

export interface InboxListDiscoverableChannelsOpInput {
  AccountID: string;
}

export interface InboxListDiscoverableChannelsOpOutput {
  Success: boolean;
  AccountID: string;
  ChannelsJSON: string;
  SubscriptionJSON: string;
  AdminConsentRequired?: boolean;
  MissingScopesJSON?: string;
  WarningMessage?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListDiscoverableChannels')
export class InboxListDiscoverableChannelsServerOperation extends BaseRemotableOperation<
  InboxListDiscoverableChannelsOpInput,
  InboxListDiscoverableChannelsOpOutput
> {
  public readonly OperationKey = 'Inbox.ListDiscoverableChannels';

  protected override async InternalExecute(
    input: InboxListDiscoverableChannelsOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListDiscoverableChannelsOpOutput> {
    const res = await getSharedInboxService().ListDiscoverableChannels(provider, user, input.AccountID);
    return {
      Success: res.Success,
      AccountID: res.AccountID,
      ChannelsJSON: JSON.stringify(res.Channels),
      SubscriptionJSON: JSON.stringify(res.Subscription),
      ...(res.AdminConsentRequired ? { AdminConsentRequired: true } : {}),
      ...(res.MissingScopes && res.MissingScopes.length > 0
        ? { MissingScopesJSON: JSON.stringify(res.MissingScopes) }
        : {}),
      ...(res.WarningMessage ? { WarningMessage: res.WarningMessage } : {}),
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
}

export interface InboxUpdateChannelSubscriptionOpInput {
  AccountID: string;
  SubscriptionJSON?: string;
  Subscription?: ChannelSubscriptionConfig;
  ResetCursor?: boolean;
}

export interface InboxUpdateChannelSubscriptionOpOutput {
  Success: boolean;
  AccountID: string;
  SubscriptionJSON?: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.UpdateChannelSubscription')
export class InboxUpdateChannelSubscriptionServerOperation extends BaseRemotableOperation<
  InboxUpdateChannelSubscriptionOpInput,
  InboxUpdateChannelSubscriptionOpOutput
> {
  public readonly OperationKey = 'Inbox.UpdateChannelSubscription';

  protected override async InternalExecute(
    input: InboxUpdateChannelSubscriptionOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxUpdateChannelSubscriptionOpOutput> {
    let parsedSubscription: unknown = input.Subscription;
    if (parsedSubscription === undefined && typeof input.SubscriptionJSON === 'string') {
      try {
        parsedSubscription = JSON.parse(input.SubscriptionJSON) as unknown;
      } catch {
        return {
          Success: false,
          AccountID: input.AccountID,
          ErrorMessage: 'SubscriptionJSON is not valid JSON.',
        };
      }
    }
    const res = await getSharedInboxService().UpdateChannelSubscription(provider, user, {
      AccountID: input.AccountID,
      Subscription: parsedSubscription,
      ResetCursor: Boolean(input.ResetCursor),
    });
    return {
      Success: res.Success,
      AccountID: res.AccountID,
      ...(res.Subscription ? { SubscriptionJSON: JSON.stringify(res.Subscription) } : {}),
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
}

export interface InboxCheckAgentEmailAvailabilityInput {
  LocalPart: string;
  Domain: string;
  ExcludeAgentID?: string | null;
}

export interface InboxCheckAgentEmailAvailabilityOutput {
  Available: boolean;
  NormalizedAddress: string | null;
  Reason?: 'invalid' | 'reserved' | 'taken';
  Message: string;
  Suggestions: string[];
}

/**
 * Non-enumerating remote operation checking whether an agent email address is valid,
 * unreserved, and available across the organization.
 */
@RegisterClass(BaseRemotableOperation, 'Inbox.CheckAgentEmailAvailability')
export class InboxCheckAgentEmailAvailabilityServerOperation extends BaseRemotableOperation<
  InboxCheckAgentEmailAvailabilityInput,
  InboxCheckAgentEmailAvailabilityOutput
> {
  public readonly OperationKey = 'Inbox.CheckAgentEmailAvailability';

  protected override async InternalExecute(
    input: InboxCheckAgentEmailAvailabilityInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxCheckAgentEmailAvailabilityOutput> {
    return getSharedInboxService().CheckAgentEmailAvailability(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListFeed')
export class InboxListFeedServerOperation extends InboxListFeedOperation {
  protected override async InternalExecute(
    input: InboxListFeedInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListFeedOutput> {
    return GetSharedUnifiedFeedService().ListFeed(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetNotification')
export class InboxGetNotificationServerOperation extends InboxGetNotificationOperation {
  protected override async InternalExecute(
    input: InboxGetNotificationInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetNotificationOutput> {
    return GetSharedUnifiedFeedService().GetOwnedNotification(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.PreviewNotificationEmail')
export class InboxPreviewNotificationEmailServerOperation extends InboxPreviewNotificationEmailOperation {
  protected override async InternalExecute(
    input: InboxPreviewNotificationEmailInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxPreviewNotificationEmailOutput> {
    return GetSharedUnifiedFeedService().PreviewNotificationEmail(provider, user, input);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SendTestNotificationEmail')
export class InboxSendTestNotificationEmailServerOperation extends InboxSendTestNotificationEmailOperation {
  protected override async InternalExecute(
    input: InboxSendTestNotificationEmailInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSendTestNotificationEmailOutput> {
    return GetSharedUnifiedFeedService().SendTestNotificationEmail(provider, user, input);
  }
}

export interface InboxListDeletedItemsOpInput {
  AccountID?: string;
  ChannelTypeID?: string;
  StartRow?: number;
  Limit?: number;
  IncludeViewCounts?: boolean;
  SyncFromProvider?: boolean;
}

export interface InboxListDeletedItemsOpOutput extends InboxListThreadsOutput {
  ViewCountsJSON?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListDeletedItems')
export class InboxListDeletedItemsServerOperation extends BaseRemotableOperation<
  InboxListDeletedItemsOpInput,
  InboxListDeletedItemsOpOutput
> {
  public readonly OperationKey = 'Inbox.ListDeletedItems';

  protected override async InternalExecute(
    input: InboxListDeletedItemsOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListDeletedItemsOpOutput> {
    const res = await getSharedInboxService().ListDeletedItems(provider, user, input);
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for the caller via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const safeRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, user) ?? rawRows;
    return {
      ThreadsJSON: JSON.stringify(safeRows),
      ThreadSummariesJSON: JSON.stringify(res.ThreadSummaries),
      TotalCount: res.TotalCount,
      ...(res.ViewCounts ? { ViewCountsJSON: JSON.stringify(res.ViewCounts) } : {}),
    };
  }
}

export interface InboxThreadIdOpInput {
  ThreadID: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.DeleteThread')
export class InboxDeleteThreadServerOperation extends BaseRemotableOperation<
  InboxThreadIdOpInput,
  InboxSimpleActionOutput
> {
  public readonly OperationKey = 'Inbox.DeleteThread';

  protected override async InternalExecute(
    input: InboxThreadIdOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return getSharedInboxService().DeleteThread(provider, user, input.ThreadID);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.RestoreThread')
export class InboxRestoreThreadServerOperation extends BaseRemotableOperation<
  InboxThreadIdOpInput,
  InboxSimpleActionOutput
> {
  public readonly OperationKey = 'Inbox.RestoreThread';

  protected override async InternalExecute(
    input: InboxThreadIdOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return getSharedInboxService().RestoreThread(provider, user, input.ThreadID);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.PermanentDeleteThread')
export class InboxPermanentDeleteThreadServerOperation extends BaseRemotableOperation<
  InboxThreadIdOpInput,
  InboxSimpleActionOutput
> {
  public readonly OperationKey = 'Inbox.PermanentDeleteThread';

  protected override async InternalExecute(
    input: InboxThreadIdOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return getSharedInboxService().PermanentDeleteThread(provider, user, input.ThreadID);
  }
}

export interface InboxEmptyTrashOpInput {
  AccountID?: string;
  ChannelTypeID?: string;
}

export interface InboxEmptyTrashOpOutput {
  Success: boolean;
  DeletedCount: number;
  ProviderDeletedCount: number;
  EmptiedAccountsJSON: string;
  ErrorMessage?: string;
}

@RegisterClass(BaseRemotableOperation, 'Inbox.EmptyTrash')
export class InboxEmptyTrashServerOperation extends BaseRemotableOperation<
  InboxEmptyTrashOpInput,
  InboxEmptyTrashOpOutput
> {
  public readonly OperationKey = 'Inbox.EmptyTrash';

  protected override async InternalExecute(
    input: InboxEmptyTrashOpInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxEmptyTrashOpOutput> {
    const res = await getSharedInboxService().EmptyTrash(provider, user, {
      AccountID: input.AccountID,
      ChannelTypeID: input.ChannelTypeID,
    });
    return {
      Success: res.Success,
      DeletedCount: res.DeletedCount,
      ProviderDeletedCount: res.ProviderDeletedCount,
      EmptiedAccountsJSON: JSON.stringify(res.EmptiedAccounts),
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
}
