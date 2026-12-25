import { RunView, type IMetadataProvider } from '@memberjunction/core';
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
  InboxListSnapshotsForRecordOperation,
  InboxListThreadsOperation,
  InboxMarkReadOperation,
  InboxReplyToThreadOperation,
  InboxResolveEntityHovercardOperation,
  InboxSaveGovernancePolicyOperation,
  InboxSaveRuleOperation,
  InboxSearchOperation,
  InboxSendMessageOperation,
  InboxSubmitLinkFeedbackOperation,
  InboxSyncAccountOperation,
  type MJInboxPromotionSinkEntity,
  type MJUserEntity,
} from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
import {
  CreateFailClosedGovernancePolicy,
  type InboxAccountModel,
  type InboxAttachSubmission,
  type InboxChannelTypeModel,
  type InboxComposeSubmission,
  type InboxDraftRequestModel,
  type InboxDraftResultModel,
  type InboxEffectiveGovernanceState,
  type InboxEntityLinkModel,
  type InboxGovernancePolicyModel,
  type InboxHovercardModel,
  type InboxLinkFeedbackKind,
  type InboxMessageModel,
  type InboxParticipantModel,
  type InboxPromotionSinkModel,
  type InboxRecipientCandidate,
  type InboxRecordTimelineItem,
  type InboxReplySubmission,
  type InboxRuleModel,
  type InboxSearchResultItem,
  type InboxSendResultModel,
  type InboxSlotContributionModel,
  type InboxThreadActionKind,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';

/** Default snooze duration in hours when user clicks the quick Snooze action. */
const DEFAULT_QUICK_SNOOZE_HOURS = 4; // half-workday default snooze interval

/** Maximum initial threads fetched on workspace load. */
const DEFAULT_INITIAL_THREAD_LIMIT = 50; // calm inbox page size matching server default

/** Maximum directory recipient candidates loaded for Compose autocomplete. */
const DEFAULT_RECIPIENT_DIRECTORY_LIMIT = 100; // fast local type-ahead list

type RawRow = Record<string, string | number | boolean | null | undefined>;

function safeParseArray<T>(json: string | undefined | null): T[] {
  if (!json || !json.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function safeParseRecord<T extends object>(json: string | undefined | null, fallback: T): T {
  if (!json || !json.trim()) return fallback;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asBool(val: unknown, fallback = false): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

/**
 * Typed client adapter routing all Unified Inbox v3 operations through `IMetadataProvider` (RO-3).
 * Never touches global `Metadata.Provider` or Angular Router.
 */
export class InboxRemoteDataAdapter {
  constructor(private readonly provider: IMetadataProvider) {}

  /** Load full initial workspace state (channels, accounts, threads, rules, governance, sinks, slots). */
  public async LoadWorkspaceData(): Promise<InboxWorkspaceData> {
    const [channelsRes, threadsRes, rulesRes, govRes, slotsRes, sinks, candidates] = await Promise.all([
      new InboxListChannelsOperation().Execute({ IncludeInactive: false }, { provider: this.provider }),
      new InboxListThreadsOperation().Execute({ Limit: DEFAULT_INITIAL_THREAD_LIMIT }, { provider: this.provider }),
      new InboxListRulesOperation().Execute({ IncludeInactive: true }, { provider: this.provider }),
      new InboxGetEffectiveGovernancePolicyOperation().Execute({}, { provider: this.provider }),
      new InboxGetAgentSlotContributionsOperation().Execute({}, { provider: this.provider }),
      this.loadPromotionSinks(),
      this.loadRecipientCandidates(),
    ]);

    const rawChannelTypes = safeParseArray<RawRow>(channelsRes.Output?.ChannelTypesJSON);
    const channelTypes = rawChannelTypes.map((row) => this.mapChannelType(row));
    const channelById = new UUIDMap<InboxChannelTypeModel>();
    for (const ch of channelTypes) {
      channelById.Set(ch.ID, ch);
    }

    const rawAccounts = safeParseArray<RawRow>(channelsRes.Output?.AccountsJSON);
    const accounts = rawAccounts.map((row) => this.mapAccount(row, channelById));
    const accountById = new UUIDMap<InboxAccountModel>();
    for (const acct of accounts) {
      accountById.Set(acct.ID, acct);
    }

    const rawThreads = safeParseArray<RawRow>(threadsRes.Output?.ThreadsJSON);
    const threads = rawThreads.map((row) => this.mapThreadRow(row, accountById, channelById));

    const rawRules = safeParseArray<RawRow>(rulesRes.Output?.RulesJSON);
    const rules = rawRules.map((row) => this.mapRuleRow(row));

    const governance = this.mapGovernance(
      govRes.Output?.EffectivePolicyJSON,
      govRes.Output?.LockedByTierJSON,
      govRes.Output?.AppliedPolicyIDsJSON,
    );

    const slotContributions = safeParseArray<InboxSlotContributionModel>(
      slotsRes.Output?.ContributionsJSON,
    );

    return {
      ChannelTypes: channelTypes,
      Accounts: accounts,
      Threads: threads,
      Rules: rules,
      Governance: governance,
      PromotionSinks: sinks,
      PromotionTargets: [],
      RecipientCandidates: candidates,
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: slotContributions,
    };
  }

  /** Hydrate full messages, RLS-verified entity links, and AudienceHash for a single thread. */
  public async HydrateThread(
    thread: InboxThreadModel,
  ): Promise<InboxThreadModel> {
    const res = await new InboxGetThreadOperation().Execute(
      { ThreadID: thread.ID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output?.Found) {
      return thread;
    }

    const rawMessages = safeParseArray<RawRow>(res.Output.MessagesJSON);
    const rawLinks = safeParseArray<RawRow>(res.Output.LinksJSON);
    const tags = safeParseArray<string>(res.Output.TagsJSON);

    return {
      ...thread,
      Messages: rawMessages.map((m) => this.mapMessageRow(m)),
      EntityLinks: rawLinks.map((l) => this.mapEntityLinkRow(l)),
      Tags: tags.length > 0 ? tags : thread.Tags,
      AudienceHash: res.Output.AudienceHash ?? thread.AudienceHash,
    };
  }

  /** Trigger incremental sync on a connected Inbox account. */
  public async SyncAccount(accountID: string): Promise<boolean> {
    const res = await new InboxSyncAccountOperation().Execute(
      { AccountID: accountID, ForceFullSync: false },
      { provider: this.provider },
    );
    return Boolean(res.Success);
  }

  /** Execute server-side search via `Inbox.Search`. */
  public async SearchThreads(query: string): Promise<InboxSearchResultItem[]> {
    const res = await new InboxSearchOperation().Execute(
      { Query: query, Limit: 20 },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) return [];
    const rows = safeParseArray<RawRow>(res.Output.ThreadsJSON);
    return rows.map((row) => ({
      Kind: 'Thread' as const,
      ID: `thread:${asString(row['ID'])}`,
      Title: asString(row['Subject'], '(No subject)'),
      Subtitle: `${asString(row['LastSenderName'] ?? row['SenderName'])} · ${asString(row['Snippet'])}`,
      MetaLabel: 'Inbox',
      ThreadID: asString(row['ID']),
    }));
  }

  /** Execute Read / Unread / Archive / Reopen / Snooze actions via RO-3. */
  public async ApplyThreadAction(
    threadID: string,
    action: InboxThreadActionKind,
  ): Promise<boolean> {
    if (action === 'MarkRead' || action === 'MarkUnread') {
      const res = await new InboxMarkReadOperation().Execute(
        { ThreadID: threadID, IsRead: action === 'MarkRead' },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'Archive' || action === 'Reopen' || action === 'Snooze') {
      const snoozedUntil =
        action === 'Snooze'
          ? new Date(Date.now() + DEFAULT_QUICK_SNOOZE_HOURS * 3_600_000).toISOString()
          : undefined;
      const res = await new InboxArchiveOrSnoozeOperation().Execute(
        { ThreadID: threadID, Operation: action, SnoozedUntil: snoozedUntil },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    return true;
  }

  /** Queue a brand-new Compose message through `Inbox.SendMessage`. */
  public async SendMessage(payload: InboxComposeSubmission): Promise<InboxSendResultModel> {
    const recipients = [...payload.To, ...payload.CC, ...payload.BCC];
    const res = await new InboxSendMessageOperation().Execute(
      {
        AccountID: payload.AccountID,
        Subject: payload.Subject,
        BodyPlainText: payload.BodyPlainText,
        RecipientsJSON: JSON.stringify(recipients),
        ExpectedAudienceHash: payload.ExpectedAudienceHash,
        ExternalAcknowledged: payload.ExternalAcknowledged,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, OutboxState: 'None', ErrorMessage: res.ErrorMessage ?? 'Send failed.' };
    }
    return {
      Success: res.Output.Success,
      ThreadID: res.Output.ThreadID,
      MessageID: res.Output.MessageID,
      OutboxState: this.normalizeOutboxState(res.Output.OutboxState),
      OutboxSendsAt: res.Output.OutboxSendsAt,
      AudienceHash: res.Output.AudienceHash,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Queue a Reply / Reply All / Forward through `Inbox.ReplyToThread`. */
  public async ReplyToThread(payload: InboxReplySubmission): Promise<InboxSendResultModel> {
    const res = await new InboxReplyToThreadOperation().Execute(
      {
        ThreadID: payload.ThreadID,
        MessageKind: payload.MessageKind,
        Subject: payload.Subject,
        BodyPlainText: payload.BodyPlainText,
        RecipientsJSON: JSON.stringify(payload.Recipients),
        ExpectedAudienceHash: payload.ExpectedAudienceHash,
        ExternalAcknowledged: payload.ExternalAcknowledged,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, OutboxState: 'None', ErrorMessage: res.ErrorMessage ?? 'Reply failed.' };
    }
    return {
      Success: res.Output.Success,
      ThreadID: res.Output.ThreadID,
      MessageID: res.Output.MessageID,
      OutboxState: this.normalizeOutboxState(res.Output.OutboxState),
      OutboxSendsAt: res.Output.OutboxSendsAt,
      AudienceHash: res.Output.AudienceHash,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Cancel a queued Server Undo Outbox message. */
  public async CancelUndoOutbox(messageID: string): Promise<boolean> {
    const res = await new InboxCancelUndoOutboxOperation().Execute(
      { MessageID: messageID },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Invoke user-requested `Inbox.DraftReply`. */
  public async DraftReply(request: InboxDraftRequestModel): Promise<InboxDraftResultModel> {
    const res = await new InboxDraftReplyOperation().Execute(
      {
        ThreadID: request.ThreadID,
        MessageKind: request.MessageKind,
        Instructions: request.Instructions,
        PersistDraft: false,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Draft reply failed.' };
    }
    return {
      Success: res.Output.Success,
      DraftMessageID: res.Output.DraftMessageID ?? null,
      Subject: res.Output.Subject ?? null,
      BodyPlainText: res.Output.BodyPlainText ?? null,
      Cautions: safeParseArray<string>(res.Output.CautionsJSON),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Resolve live RLS/FLS-verified Hovercard preview. */
  public async ResolveHovercard(link: InboxEntityLinkModel): Promise<InboxHovercardModel> {
    const res = await new InboxResolveEntityHovercardOperation().Execute(
      { TargetEntityID: link.EntityID, TargetRecordID: link.RecordID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Allowed: false,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: link.DisplayName,
        Fields: {},
        Reason: res.ErrorMessage ?? 'Unable to verify permissions.',
      };
    }
    const fields = safeParseRecord<Record<string, string>>(res.Output.FieldsJSON, {});
    return {
      Allowed: res.Output.Allowed,
      EntityID: link.EntityID,
      EntityName: res.Output.EntityName ?? link.EntityName,
      RecordID: res.Output.RecordID ?? link.RecordID,
      DisplayName: res.Output.DisplayName ?? link.DisplayName,
      Fields: fields,
      Reason: res.Output.Reason ?? null,
    };
  }

  /** Record owner-scoped Confirm / Dismiss / Correct feedback on an entity link. */
  public async SubmitLinkFeedback(linkID: string, feedback: InboxLinkFeedbackKind): Promise<boolean> {
    const res = await new InboxSubmitLinkFeedbackOperation().Execute(
      { LinkID: linkID, Feedback: feedback },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Attach thread/message as Private Link or redacted Shared Snapshot. */
  public async AttachToRecord(
    submission: InboxAttachSubmission,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const res = await new InboxAttachToRecordOperation().Execute(
      {
        ThreadID: submission.ThreadID,
        MessageID: submission.MessageID ?? undefined,
        TargetEntityID: submission.TargetEntityID,
        TargetRecordID: submission.TargetRecordID,
        Mode: submission.Mode,
        SinkDriverClass: submission.SinkDriverClass,
        RedactionSpansJSON: JSON.stringify(submission.RedactionSpans),
        AcknowledgeWarnings: submission.AcknowledgeWarnings,
      },
      { provider: this.provider },
    );
    return {
      Success: Boolean(res.Success && res.Output?.Success),
      ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage,
    };
  }

  /** Save a deterministic Inbox rule. */
  public async SaveRule(rule: InboxRuleModel): Promise<boolean> {
    const res = await new InboxSaveRuleOperation().Execute(
      {
        RuleID: rule.ID.startsWith('rule-') ? undefined : rule.ID,
        Name: rule.Name,
        Scope: rule.Scope,
        Priority: rule.Priority,
        ConditionsJSON: JSON.stringify({
          Field: rule.ConditionField,
          Value: rule.ConditionValue,
        }),
        ActionsJSON: JSON.stringify({
          Type: rule.ActionType,
          Value: rule.ActionValue,
        }),
        IsActive: rule.IsActive,
      },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Save user-scope governance policy overrides (clamped monotonically server-side). */
  public async SaveGovernance(patch: Partial<InboxGovernancePolicyModel>): Promise<boolean> {
    const res = await new InboxSaveGovernancePolicyOperation().Execute(
      {
        Name: 'User Inbox Governance Settings',
        ScopeLevel: 'User',
        AllowExternalAutoSend: patch.AllowExternalAutoSend,
        AllowInternalAutoSend: patch.AllowInternalAutoSend,
        AllowAgentDrafting: patch.AllowAgentDrafting,
        RequireApprovalForExternal: patch.RequireApprovalForExternal,
        MaxAutoSendsPerHour: patch.MaxAutoSendsPerHour,
        UndoWindowSeconds: patch.UndoWindowSeconds,
        BusyChatCollapseThreshold: patch.BusyChatCollapseThreshold,
        EnableAITriage: patch.EnableAITriage,
        DefaultTriagePromptID: patch.DefaultTriagePromptID ?? undefined,
        DefaultDraftPromptID: patch.DefaultDraftPromptID ?? undefined,
      },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Load redacted Shared Snapshots attached to an MJ business record for `<mj-inbox-record-timeline>`. */
  public async ListSnapshotsForRecord(
    entityName: string,
    recordID: string,
  ): Promise<{ Allowed: boolean; Items: InboxRecordTimelineItem[]; Reason?: string }> {
    const entity = this.provider.EntityByName(entityName);
    if (!entity) {
      return { Allowed: false, Items: [], Reason: `Entity '${entityName}' not found in metadata.` };
    }
    const res = await new InboxListSnapshotsForRecordOperation().Execute(
      { TargetEntityID: entity.ID, TargetRecordID: recordID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Allowed: false, Items: [], Reason: res.ErrorMessage ?? 'Failed to load record timeline.' };
    }
    const rawItems = safeParseArray<RawRow>(res.Output.SnapshotsJSON);
    const items: InboxRecordTimelineItem[] = rawItems.map((row) => ({
      ID: asString(row['ID']),
      ThreadID: asString(row['ThreadID']),
      Subject: asString(row['Subject'], '(Redacted Snapshot)'),
      RedactedSnippet: asString(row['RedactedText'] ?? row['RedactedSnippet'] ?? row['Snippet']),
      ChannelDisplayName: asString(row['ChannelDisplayName'], 'Inbox'),
      PromotedByName: asString(row['PromotedByName'], 'Team Member'),
      PromotedAt: asString(row['PromotedAt'] ?? row['__mj_CreatedAt']),
      SinkDriverClass: asString(row['SinkDriverClass'], 'CoreInboxSnapshot'),
      RedactionCount: asNumber(row['RedactionCount'], 0),
    }));
    return { Allowed: res.Output.Allowed, Items: items, Reason: res.Output.Reason };
  }

  private async loadPromotionSinks(): Promise<InboxPromotionSinkModel[]> {
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJInboxPromotionSinkEntity>(
      {
        EntityName: 'MJ: Inbox Promotion Sinks',
        ExtraFilter: 'IsActive = 1',
        OrderBy: 'DisplayName ASC',
        ResultType: 'simple',
      },
      this.provider.CurrentUser,
    );
    if (!res.Success) return [];
    return res.Results.map((row) => ({
      ID: row.ID,
      Name: row.Name,
      DisplayName: row.DisplayName,
      DriverClass: row.DriverClass,
      SupportsRedaction: row.SupportsRedaction,
      SupportsWORM: row.SupportsWORM,
    }));
  }

  private async loadRecipientCandidates(): Promise<InboxRecipientCandidate[]> {
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJUserEntity>(
      {
        EntityName: 'MJ: Users',
        ExtraFilter: 'IsActive = 1',
        OrderBy: 'Name ASC',
        MaxRows: DEFAULT_RECIPIENT_DIRECTORY_LIMIT,
        Fields: ['ID', 'Name', 'Email'],
        ResultType: 'simple',
      },
      this.provider.CurrentUser,
    );
    if (!res.Success) return [];
    return res.Results.filter((u) => Boolean(u.Email)).map((u) => ({
      ID: u.ID,
      Name: u.Name,
      Address: u.Email,
      Organization: 'MemberJunction Directory',
      EntityName: 'MJ: Users',
      IsExternal: false,
    }));
  }

  private mapChannelType(row: RawRow): InboxChannelTypeModel {
    const caps = safeParseRecord<Record<string, unknown>>(asString(row['CapabilitiesJSON']), {});
    const shapeRaw = asString(caps['Shape'], 'Mail');
    const shape = shapeRaw === 'Conversation' || shapeRaw === 'Ticket' ? shapeRaw : 'Mail';
    const catRaw = asString(row['Category'], 'FirstParty');
    const category = catRaw === 'OpenApp' || catRaw === 'Custom' ? catRaw : 'FirstParty';

    return {
      ID: asString(row['ID']),
      Name: asString(row['Name']),
      DisplayName: asString(row['DisplayName'] ?? row['Name']),
      DriverClass: asString(row['DriverClass']),
      Category: category,
      AuthMode: asString(row['AuthMode'], 'OAuthDelegated'),
      Icon: asString(row['Icon'], 'fa-solid fa-envelope'),
      BrandToken: asString(row['BrandToken']) || null,
      IsActive: asBool(row['IsActive'], true),
      Capabilities: {
        Shape: shape,
        SupportsRichHtml: asBool(caps['SupportsRichHtml'], true),
        SupportsThreads: asBool(caps['SupportsThreads'], true),
        SupportsAttachments: asBool(caps['SupportsAttachments'], true),
        ReadStateMode: 'Bidirectional',
        CachePolicy: asString(caps['CachePolicy']) === 'NoCache' ? 'NoCache' : 'EncryptedBodyCache',
        ExternalAudienceAware: asBool(caps['ExternalAudienceAware'], true),
      },
    };
  }

  private mapAccount(
    row: RawRow,
    channelById: UUIDMap<InboxChannelTypeModel>,
  ): InboxAccountModel {
    const chTypeId = asString(row['ChannelTypeID']);
    const ch = channelById.Get(chTypeId);
    const scopeRaw = asString(row['AccountScope'], 'Personal');
    const scope =
      scopeRaw === 'OrgShared' || scopeRaw === 'NativeVirtual' ? scopeRaw : 'Personal';
    const healthRaw = asString(row['HealthStatus'], 'Healthy');
    const health =
      healthRaw === 'ReauthRequired' || healthRaw === 'Throttled' || healthRaw === 'Disconnected'
        ? healthRaw
        : 'Healthy';

    return {
      ID: asString(row['ID']),
      ChannelTypeID: chTypeId,
      ChannelTypeName: ch?.Name ?? asString(row['ChannelType'], 'Channel'),
      DriverClass: ch?.DriverClass ?? 'Unknown',
      Category: ch?.Category ?? 'FirstParty',
      DisplayLabel: asString(row['DisplayLabel'], 'Connected Account'),
      AddressOrHandle: asString(row['AddressOrHandle']),
      AccountScope: scope,
      HealthStatus: health,
      LastSyncedAt: asString(row['LastSyncedAt']) || null,
      IsActive: asBool(row['IsActive'], true),
    };
  }

  private mapThreadRow(
    row: RawRow,
    accountById: UUIDMap<InboxAccountModel>,
    channelById: UUIDMap<InboxChannelTypeModel>,
  ): InboxThreadModel {
    const accountId = asString(row['AccountID']);
    const acct = accountById.Get(accountId);
    const ch = acct ? channelById.Get(acct.ChannelTypeID) : undefined;
    const statusRaw = asString(row['Status'], 'Open');
    const status =
      statusRaw === 'Snoozed' || statusRaw === 'Archived' || statusRaw === 'Deleted'
        ? statusRaw
        : 'Open';

    return {
      ID: asString(row['ID']),
      AccountID: accountId,
      ChannelTypeID: acct?.ChannelTypeID ?? '',
      ChannelDisplayName: ch?.DisplayName ?? acct?.ChannelTypeName ?? 'Inbox',
      ChannelDriverClass: ch?.DriverClass ?? acct?.DriverClass ?? '',
      ChannelCategory: ch?.Category ?? 'FirstParty',
      ChannelShape: ch?.Capabilities.Shape ?? 'Mail',
      Subject: asString(row['Subject'], '(No subject)'),
      Snippet: asString(row['Snippet']),
      SenderName: asString(row['LastSenderName'] ?? row['SenderName'], 'Unknown Sender'),
      SenderAddress: asString(row['LastSenderAddress'] ?? row['SenderAddress']),
      Participants: safeParseArray<InboxParticipantModel>(asString(row['ParticipantsJSON'])),
      LastActivityAt: asString(row['LastMessageAt'] ?? row['__mj_UpdatedAt'] ?? new Date().toISOString()),
      Status: status,
      IsRead: asBool(row['IsRead'], false),
      IsStarred: asBool(row['IsStarred'], false),
      NeedsReply: asBool(row['NeedsReply'], !asBool(row['IsRead'], false)),
      IsExternalAudience: asBool(row['IsExternalAudience'], false),
      HasSentMessage: asBool(row['HasSentMessage'], false),
      MessageCount: asNumber(row['MessageCount'], 1),
      MessagesPerHour: asNumber(row['MessagesPerHour'], 1),
      MentionsCurrentUser: asBool(row['MentionsCurrentUser'], false),
      SnoozedUntil: asString(row['SnoozedUntil']) || null,
      AudienceHash: asString(row['AudienceHash']) || null,
      Tags: [],
      PromotionState: 'None',
      EntityLinks: [],
      Messages: [],
    };
  }

  private mapMessageRow(row: RawRow): InboxMessageModel {
    const kindRaw = asString(row['MessageKind'], 'Original');
    const kind =
      kindRaw === 'Reply' || kindRaw === 'Reply All' || kindRaw === 'Forward' || kindRaw === 'Draft'
        ? kindRaw
        : 'Original';

    return {
      ID: asString(row['ID']),
      ThreadID: asString(row['ThreadID']),
      MessageKind: kind,
      Direction: asString(row['Direction']) === 'Outbound' ? 'Outbound' : 'Inbound',
      SenderName: asString(row['SenderName'], 'Unknown'),
      SenderAddress: asString(row['SenderAddress']),
      Recipients: safeParseArray<InboxParticipantModel>(asString(row['RecipientsJSON'])),
      Subject: asString(row['Subject']),
      BodyPlainText: asString(row['BodyPlainText']),
      BodyHTML: asString(row['BodyHTML']) || null,
      SentOrReceivedAt: asString(row['ReceivedAt'] ?? row['SentAt'] ?? row['__mj_CreatedAt']),
      IsExternalAudience: asBool(row['IsExternalAudience'], false),
      OutboxState: this.normalizeOutboxState(asString(row['OutboxState'])),
      OutboxSendsAt: asString(row['OutboxSendsAt']) || null,
    };
  }

  private mapEntityLinkRow(row: RawRow): InboxEntityLinkModel {
    const stateRaw = asString(row['State'], 'Proposed');
    const state =
      stateRaw === 'Confirmed' || stateRaw === 'Dismissed' || stateRaw === 'Corrected'
        ? stateRaw
        : 'Proposed';

    return {
      ID: asString(row['ID']),
      ThreadID: asString(row['ThreadID']),
      MessageID: asString(row['MessageID']) || null,
      EntityID: asString(row['TargetEntityID']),
      EntityName: asString(row['TargetEntity'] ?? row['EntityName'], 'Record'),
      RecordID: asString(row['TargetRecordID']),
      DisplayName: asString(row['DisplayName'] ?? row['MatchedText'], 'Linked Record'),
      MatchedText: asString(row['MatchedText']),
      State: state,
      Confidence: typeof row['Confidence'] === 'number' ? row['Confidence'] : null,
    };
  }

  private mapRuleRow(row: RawRow): InboxRuleModel {
    const cond = safeParseRecord<Record<string, unknown>>(asString(row['ConditionsJSON']), {});
    const act = safeParseRecord<Record<string, unknown>>(asString(row['ActionsJSON']), {});
    const scopeRaw = asString(row['Scope'], 'User');
    const scope = scopeRaw === 'Org Lock' || scopeRaw === 'Org Default' ? scopeRaw : 'User';

    return {
      ID: asString(row['ID']),
      Name: asString(row['Name'], 'Untitled Rule'),
      Scope: scope,
      Priority: asNumber(row['Priority'], 100),
      ConditionField: (asString(cond['Field'], 'SubjectContains') as InboxRuleModel['ConditionField']),
      ConditionValue: asString(cond['Value']),
      ActionType: (asString(act['Type'], 'ApplyTag') as InboxRuleModel['ActionType']),
      ActionValue: asString(act['Value']),
      IsActive: asBool(row['IsActive'], true),
    };
  }

  private mapGovernance(
    effectiveJson: string | undefined,
    lockedJson: string | undefined,
    appliedJson: string | undefined,
  ): InboxEffectiveGovernanceState {
    const baseline = CreateFailClosedGovernancePolicy();
    const parsedPolicy = safeParseRecord<Partial<InboxGovernancePolicyModel>>(effectiveJson, {});
    return {
      EffectivePolicy: { ...baseline, ...parsedPolicy },
      LockedByTier: safeParseRecord<InboxEffectiveGovernanceState['LockedByTier']>(lockedJson, {}),
      AppliedPolicyIDs: safeParseArray<string>(appliedJson),
    };
  }

  private normalizeOutboxState(
    raw: string | undefined,
  ): InboxSendResultModel['OutboxState'] {
    switch (raw) {
      case 'Queued':
      case 'Sending':
      case 'Sent':
      case 'Cancelled':
      case 'Failed':
        return raw;
      default:
        return 'None';
    }
  }
}
