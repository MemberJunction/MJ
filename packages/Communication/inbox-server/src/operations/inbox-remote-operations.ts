import { RegisterClass, EscapeSQLString } from '@memberjunction/global';
import { BaseRemotableOperation, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  InboxArchiveOrSnoozeOperation,
  InboxAttachToRecordOperation,
  InboxCancelUndoOutboxOperation,
  InboxDraftReplyOperation,
  InboxGetAgentSlotContributionsOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListRulesOperation,
  InboxListThreadsOperation,
  InboxMarkReadOperation,
  InboxPreviewPromotionOperation,
  InboxReplyToThreadOperation,
  InboxResolveEntityHovercardOperation,
  InboxSaveGovernancePolicyOperation,
  InboxSaveRuleOperation,
  InboxSearchOperation,
  InboxSendMessageOperation,
  InboxSubmitLinkFeedbackOperation,
  InboxSyncAccountOperation,
  type InboxArchiveOrSnoozeInput,
  type InboxAttachToRecordInput,
  type InboxAttachToRecordOutput,
  type InboxCancelUndoOutboxInput,
  type InboxDraftReplyInput,
  type InboxDraftReplyOutput,
  type InboxGetAgentSlotContributionsInput,
  type InboxGetAgentSlotContributionsOutput,
  type InboxGetEffectiveGovernancePolicyInput,
  type InboxGetEffectiveGovernancePolicyOutput,
  type InboxGetThreadInput,
  type InboxGetThreadOutput,
  type InboxListChannelsInput,
  type InboxListChannelsOutput,
  type InboxListRulesInput,
  type InboxListRulesOutput,
  type InboxListThreadsInput,
  type InboxListThreadsOutput,
  type InboxMarkReadInput,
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
  type InboxSendMessageInput,
  type InboxSendMessageOutput,
  type InboxSimpleActionOutput,
  type InboxSubmitLinkFeedbackInput,
  type InboxSyncAccountInput,
  type InboxSyncAccountOutput,
  type MJInboxEntityLinkEntity,
  type MJInboxGovernancePolicyEntity,
  type MJInboxMessageEntity,
  type MJInboxRuleEntity,
  type MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';
import { LoadAndResolveEffectiveInboxPolicy } from '../governance/governance-policy-engine.js';
import type { RedactionSpan } from '../promotion/promotion-service.js';
import type { InboxUISlotName } from '../registries/base-agent-extension.js';
import { InboxService } from '../engine/inbox-service.js';

const sharedInboxService = new InboxService();

function safeParseArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListChannels')
export class InboxListChannelsServerOperation extends InboxListChannelsOperation {
  protected async InternalExecute(
    input: InboxListChannelsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListChannelsOutput> {
    const data = await sharedInboxService.ListChannels(provider, user, Boolean(input.IncludeInactive));
    return {
      // fls-guard: loaded as the caller; width follows its user
      ChannelTypesJSON: JSON.stringify(data.ChannelTypes.map((c) => c.GetAll())),
      // fls-guard: loaded as the caller; width follows its user
      AccountsJSON: JSON.stringify(data.Accounts.map((a) => a.GetAll())),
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
    const res = await sharedInboxService.SyncAccount(provider, user, input.AccountID, Boolean(input.ForceFullSync));
    return { ...res, AccountID: input.AccountID };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ListThreads')
export class InboxListThreadsServerOperation extends InboxListThreadsOperation {
  protected async InternalExecute(
    input: InboxListThreadsInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxListThreadsOutput> {
    const res = await sharedInboxService.ListThreads(provider, user, input);
    // fls-guard: loaded as the caller; width follows its user
    return { ThreadsJSON: JSON.stringify(res.Threads.map((t) => t.GetAll())), TotalCount: res.TotalCount };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetThread')
export class InboxGetThreadServerOperation extends InboxGetThreadOperation {
  protected async InternalExecute(
    input: InboxGetThreadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetThreadOutput> {
    const res = await sharedInboxService.GetThread(provider, user, input.ThreadID);
    if (!res.Thread) return { Found: false };
    return {
      Found: true,
      // fls-guard: loaded as the caller; width follows its user
      ThreadJSON: JSON.stringify(res.Thread.GetAll()),
      // fls-guard: loaded as the caller; width follows its user
      MessagesJSON: JSON.stringify(res.Messages.map((m) => m.GetAll())),
      // fls-guard: loaded as the caller; width follows its user
      LinksJSON: JSON.stringify(res.Links.map((l) => l.GetAll())),
      TagsJSON: JSON.stringify(res.Tags),
      AudienceHash: res.AudienceHash ?? undefined,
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
    const res = await sharedInboxService.ListThreads(provider, user, input);
    // fls-guard: loaded as the caller; width follows its user
    return { ThreadsJSON: JSON.stringify(res.Threads.map((t) => t.GetAll())), TotalCount: res.TotalCount };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.SendMessage')
export class InboxSendMessageServerOperation extends InboxSendMessageOperation {
  protected async InternalExecute(
    input: InboxSendMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSendMessageOutput> {
    return await sharedInboxService.SendOrReply(provider, user, {
      AccountID: input.AccountID,
      MessageKind: 'Original',
      Recipients: safeParseArray<InboxRecipient>(input.RecipientsJSON),
      Subject: input.Subject,
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: input.ExternalAcknowledged,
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
    const kind = normalizeMessageKind(input.MessageKind);
    return await sharedInboxService.SendOrReply(provider, user, {
      ThreadID: input.ThreadID,
      MessageKind: kind,
      Recipients: safeParseArray<InboxRecipient>(input.RecipientsJSON),
      Subject: input.Subject ?? '',
      BodyPlainText: input.BodyPlainText,
      BodyHTML: input.BodyHTML,
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: input.ExternalAcknowledged,
    });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.CancelUndoOutbox')
export class InboxCancelUndoOutboxServerOperation extends InboxCancelUndoOutboxOperation {
  protected async InternalExecute(
    input: InboxCancelUndoOutboxInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    return await sharedInboxService.CancelUndoOutbox(provider, user, input.MessageID);
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.MarkRead')
export class InboxMarkReadServerOperation extends InboxMarkReadOperation {
  protected async InternalExecute(
    input: InboxMarkReadInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    const thread = await loadThread(provider, user, input.ThreadID);
    if (!thread) return { Success: false, ErrorMessage: 'Thread not found.' };
    thread.IsRead = input.IsRead;
    thread.UnreadCount = input.IsRead ? 0 : Math.max(1, thread.UnreadCount);
    const saved = await thread.Save();
    return saved ? { Success: true } : { Success: false, ErrorMessage: thread.LatestResult?.CompleteMessage };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ArchiveOrSnooze')
export class InboxArchiveOrSnoozeServerOperation extends InboxArchiveOrSnoozeOperation {
  protected async InternalExecute(
    input: InboxArchiveOrSnoozeInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxSimpleActionOutput> {
    const thread = await loadThread(provider, user, input.ThreadID);
    if (!thread) return { Success: false, ErrorMessage: 'Thread not found.' };
    if (input.Operation === 'Archive') {
      thread.Status = 'Archived';
      thread.IsArchived = true;
      thread.SnoozedUntil = null;
    } else if (input.Operation === 'Snooze') {
      thread.Status = 'Snoozed';
      thread.IsArchived = false;
      thread.SnoozedUntil = input.SnoozedUntil ? new Date(input.SnoozedUntil) : null;
    } else {
      thread.Status = 'Open';
      thread.IsArchived = false;
      thread.SnoozedUntil = null;
    }
    const saved = await thread.Save();
    return saved ? { Success: true } : { Success: false, ErrorMessage: thread.LatestResult?.CompleteMessage };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.ResolveEntityHovercard')
export class InboxResolveEntityHovercardServerOperation extends InboxResolveEntityHovercardOperation {
  protected async InternalExecute(
    input: InboxResolveEntityHovercardInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxResolveEntityHovercardOutput> {
    const res = await sharedInboxService.ResolveEntityHovercard(provider, user, input.TargetEntityID, input.TargetRecordID);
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
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxEntityLinkEntity>(
      {
        EntityName: 'MJ: Inbox Entity Links',
        ExtraFilter: `ID = '${EscapeSQLString(input.LinkID)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) return { Success: false, ErrorMessage: 'Link not found.' };
    const link = res.Results[0];
    if (input.Feedback === 'Confirm') link.State = 'Confirmed';
    else if (input.Feedback === 'Dismiss') link.State = 'Dismissed';
    else {
      link.State = 'Corrected';
      if (input.CorrectedEntityID) link.TargetEntityID = input.CorrectedEntityID;
      if (input.CorrectedRecordID) link.TargetRecordID = input.CorrectedRecordID;
    }
    const saved = await link.Save();
    return saved ? { Success: true } : { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage };
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.PreviewPromotion')
export class InboxPreviewPromotionServerOperation extends InboxPreviewPromotionOperation {
  protected async InternalExecute(
    input: InboxPreviewPromotionInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxPreviewPromotionOutput> {
    const res = await sharedInboxService.PreviewPromotion(
      provider,
      user,
      input.ThreadID,
      input.MessageID,
      safeParseArray<RedactionSpan>(input.RedactionSpansJSON),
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
    const mode = input.Mode === 'Shared Snapshot' ? 'Shared Snapshot' : 'Private Link';
    return await sharedInboxService.AttachToRecord(provider, user, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID,
      TargetEntityID: input.TargetEntityID,
      TargetRecordID: input.TargetRecordID,
      Mode: mode,
      SinkDriverClass: input.SinkDriverClass,
      RedactionSpans: safeParseArray<RedactionSpan>(input.RedactionSpansJSON),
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
    const data = await sharedInboxService.GetThread(provider, user, input.ThreadID);
    if (!data.Thread) return { Success: false, ErrorMessage: 'Thread not found.' };
    const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const history = data.Messages.map((m) => `[${m.SenderName ?? m.SenderAddress ?? 'Sender'}]: ${m.BodyPlainText ?? ''}`).join('\n---\n');
    const draft = await sharedInboxService.AIService.GenerateDraftReply(provider, user, policy, {
      ChannelKind: data.Messages[data.Messages.length - 1]?.SourceChannelKind ?? 'Email',
      MessageKind: input.MessageKind ?? 'Reply',
      IsExternalAudience: data.Thread.IsExternalAudience,
      Subject: data.Thread.Subject ?? '',
      Instructions: input.Instructions,
      ThreadHistory: history,
    });
    if (!draft.Success) return { Success: false, ErrorMessage: draft.ErrorMessage };

    let draftMessageId: string | undefined;
    if (input.PersistDraft) {
      const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
      msg.ThreadID = data.Thread.ID;
      msg.AccountID = data.Thread.AccountID;
      msg.OwnerUserID = user.ID;
      msg.ProviderMessageID = `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      msg.Direction = 'Outbound';
      msg.MessageKind = 'Draft';
      msg.AuthoredBy = 'Agent Draft Unedited';
      msg.Subject = draft.Subject ?? `Re: ${data.Thread.Subject ?? ''}`;
      msg.BodyPlainText = draft.BodyPlainText ?? '';
      msg.IsDraft = true;
      msg.IsRead = true;
      msg.OutboxState = 'None';
      if (await msg.Save()) draftMessageId = msg.ID;
    }

    return {
      Success: true,
      DraftMessageID: draftMessageId,
      Subject: draft.Subject,
      BodyPlainText: draft.BodyPlainText,
      CautionsJSON: JSON.stringify(draft.Cautions),
      PromptRunID: draft.PromptRunID,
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
    const scope: MJInboxRuleEntity['Scope'] =
      input.Scope === 'Org Lock' || input.Scope === 'Org Default' ? input.Scope : 'User';
    return await sharedInboxService.SaveRule(provider, user, { ...input, Scope: scope });
  }
}

@RegisterClass(BaseRemotableOperation, 'Inbox.GetEffectiveGovernancePolicy')
export class InboxGetEffectiveGovernancePolicyServerOperation extends InboxGetEffectiveGovernancePolicyOperation {
  protected async InternalExecute(
    input: InboxGetEffectiveGovernancePolicyInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxGetEffectiveGovernancePolicyOutput> {
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user, input.DepartmentKey);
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
    const scope: MJInboxGovernancePolicyEntity['ScopeLevel'] =
      input.ScopeLevel === 'Organization' || input.ScopeLevel === 'Department' || input.ScopeLevel === 'Role'
        ? input.ScopeLevel
        : 'User';
    const res = await sharedInboxService.SaveGovernancePolicy(provider, user, { ...input, ScopeLevel: scope });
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
    const res = await sharedInboxService.GetAgentSlotContributions(provider, user, input.ThreadID, slot);
    return {
      ContributionsJSON: JSON.stringify(res.Contributions),
      EnabledExtensionCount: res.EnabledExtensionCount,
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

async function loadThread(provider: IMetadataProvider, user: UserInfo, threadId: string): Promise<MJInboxThreadEntity | null> {
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<MJInboxThreadEntity>(
    {
      EntityName: 'MJ: Inbox Threads',
      ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
      MaxRows: 1,
      ResultType: 'entity_object',
    },
    user,
  );
  return res.Success && res.Results.length > 0 ? res.Results[0] : null;
}
