import { RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
  Metadata,
  AgentExecutionContext,
  ProjectEntityValueRowsForUser,
  ProjectEntityValuesForUser,
  type IMetadataProvider,
} from '@memberjunction/core';
import type { MJInboxMessageEntity, MJInboxThreadEntity } from '@memberjunction/core-entities';
import type { RedactionSpan } from '../promotion/promotion-service.js';
import type {
  ProviderActionParamValue,
  ProviderActionSemanticAlias,
} from '../registries/base-channel-provider.js';
import type { InboxProposedRuleSpec } from '../engine/inbox-triage-workflow-helpers.js';
import type { InboxAgentBindingDenial } from '../engine/inbox-agent-binding-gate.js';
import {
  InboxService,
  type InboxThreadSummary,
  ParseAndValidateSnoozeUntil,
  ResolveInboxHmacSecret,
} from '../engine/inbox-service.js';

const DEFAULT_SEARCH_ACTION_LIMIT = 25; // matches Search Inbox Messages metadata DefaultValue
const MAX_SEARCH_ACTION_LIMIT = 100; // caps per-call agent search result size

let cachedActionInboxService: { Secret: string; Service: InboxService } | null = null;

function getActionInboxService(): InboxService {
  const currentSecret = ResolveInboxHmacSecret();
  if (!cachedActionInboxService || cachedActionInboxService.Secret !== currentSecret) {
    cachedActionInboxService = {
      Secret: currentSecret,
      Service: new InboxService({ HmacSecret: currentSecret }),
    };
  }
  return cachedActionInboxService.Service;
}

function normalizePriorityParam(raw: unknown): MJInboxThreadEntity['TriagePriority'] | undefined {
  if (typeof raw !== 'string') return undefined;
  switch (raw.trim().toLowerCase()) {
    case 'urgent':
      return 'Urgent';
    case 'high':
      return 'High';
    case 'normal':
      return 'Normal';
    case 'low':
      return 'Low';
    default:
      return undefined;
  }
}

function parseOptionalBooleanParam(raw: unknown): boolean | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  return undefined;
}

function parsePositiveLimitParam(raw: unknown): number {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
    return DEFAULT_SEARCH_ACTION_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return DEFAULT_SEARCH_ACTION_LIMIT;
  }
  return Math.min(Math.floor(n), MAX_SEARCH_ACTION_LIMIT);
}

function parseTagListParam(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => (typeof item === 'string' ? item.trim() : ''))
            .filter((item) => item.length > 0);
        }
      } catch {
        // Fall through to comma-separated parsing if string is not valid JSON.
      }
    }
    return trimmed
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function getParamValue<T>(params: RunActionParams, name: string): T | undefined {
  const found = params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase());
  return found?.Value as T | undefined;
}

function setOutputParam(params: RunActionParams, name: string, value: unknown): void {
  const existing = params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase());
  if (existing) {
    existing.Value = value;
  } else {
    params.Params.push({ Name: name, Value: value, Type: 'Output' });
  }
}

function getProvider(params: RunActionParams): IMetadataProvider {
  return params.Provider ?? Metadata.Provider;
}

function extractTrustedAgentContext(params: RunActionParams): {
  AgentID: string | null;
  AgentRunID: string | null;
} {
  if (!params.Context || typeof params.Context !== 'object') {
    return { AgentID: null, AgentRunID: null };
  }
  const ctx = params.Context as Record<string, unknown>;
  return {
    AgentID: typeof ctx.AgentID === 'string' && ctx.AgentID.trim() ? ctx.AgentID.trim() : null,
    AgentRunID: typeof ctx.AgentRunID === 'string' && ctx.AgentRunID.trim() ? ctx.AgentRunID.trim() : null,
  };
}

function fail(code: string, message: string): ActionResultSimple {
  return { Success: false, ResultCode: code, Message: message };
}

function failAgentNotBound(params: RunActionParams, denial: InboxAgentBindingDenial): ActionResultSimple {
  const primary = denial.UnboundAccounts[0] ?? null;
  const bindingRequestPayload = {
    ErrorCode: denial.ErrorCode,
    AgentID: denial.AgentID,
    Message: denial.ErrorMessage,
    AccountTypeCode: denial.PrimaryAccountTypeCode,
    ConnectedAccountID: denial.PrimaryConnectedAccountID,
    RequiredScopes: denial.RequiredScopes,
    UnboundAccounts: denial.UnboundAccounts,
  };
  const structuredErrorPayload = {
    Code: denial.ErrorCode,
    PolicyField: 'ConnectedAccountBinding',
    RemediationKind: 'bind_account',
    AgentID: denial.AgentID,
    ...(denial.PrimaryAccountTypeCode
      ? {
          AccountTypeCode: denial.PrimaryAccountTypeCode,
          ProviderSlug: denial.PrimaryAccountTypeCode,
        }
      : {}),
    ...(denial.PrimaryConnectedAccountID ? { ConnectedAccountID: denial.PrimaryConnectedAccountID } : {}),
    RequiredScopes: denial.RequiredScopes,
    Message: denial.ErrorMessage,
    UserActionMessage: denial.ErrorMessage,
    UnboundAccounts: denial.UnboundAccounts,
  };
  const actionableCommandPayload = {
    type: 'open:resource',
    label: primary
      ? `Grant Access to ${primary.ProviderName} in Connected Accounts`
      : 'Manage Agent Connected Accounts',
    icon: 'fa-plug-circle-bolt',
    resourceType: 'NavItem',
    entityName: 'My Agents',
    resourceId: 'Agents',
    parameters: {
      agent: denial.AgentID,
      tab: 'connected-accounts',
      ...(denial.PrimaryAccountTypeCode ? { provider: denial.PrimaryAccountTypeCode } : {}),
    },
  };
  setOutputParam(params, 'BindingRequestJSON', bindingRequestPayload);
  setOutputParam(params, 'StructuredErrorJSON', JSON.stringify(structuredErrorPayload));
  setOutputParam(params, 'ActionableCommandJSON', JSON.stringify(actionableCommandPayload));
  return fail('AGENT_NOT_BOUND', denial.ErrorMessage);
}

@RegisterClass(BaseAction, 'Search Inbox Messages')
export class SearchInboxMessagesAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().Search(provider, params.ContextUser, {
      AccountID: getParamValue<string>(params, 'AccountID')?.trim() || undefined,
      Query: getParamValue<string>(params, 'Query'),
      Status: getParamValue<string>(params, 'Status')?.trim() || undefined,
      CategoryID: getParamValue<string>(params, 'CategoryID')?.trim() || undefined,
      Priority: normalizePriorityParam(getParamValue<unknown>(params, 'Priority')),
      UnreadOnly: parseOptionalBooleanParam(getParamValue<unknown>(params, 'UnreadOnly')),
      TagName: getParamValue<string>(params, 'TagName')?.trim() || undefined,
      Limit: parsePositiveLimitParam(getParamValue<number | string>(params, 'Limit')),
      TrustedAgentID: trusted.AgentID,
    });
    if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
      return failAgentNotBound(params, res.BindingDenial);
    }
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for params.ContextUser via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    const projectedRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, params.ContextUser) ?? rawRows;
    const summaryByThreadId = new UUIDMap<InboxThreadSummary>();
    for (const s of res.ThreadSummaries) {
      if (s.ThreadID) summaryByThreadId.Set(s.ThreadID, s);
    }
    // Enrich projected thread rows with FLS-filtered summary provenance (channel kind, sender, tags)
    // computed by InboxService.buildThreadSummaries so agents can distinguish Email vs Teams in one call.
    const enrichedRows = projectedRows.map((row) => {
      const id = typeof row.ID === 'string' ? row.ID : '';
      const summary = id ? summaryByThreadId.Get(id) : undefined;
      if (!summary) return row;
      return {
        ...row,
        ...(summary.SenderName ? { SenderName: summary.SenderName } : {}),
        ...(summary.SenderAddress ? { SenderAddress: summary.SenderAddress } : {}),
        ...(summary.SourceChannelKind ? { SourceChannelKind: summary.SourceChannelKind } : {}),
        ...(summary.ChannelDisplayName ? { ChannelDisplayName: summary.ChannelDisplayName } : {}),
        ...(summary.ChannelCategory ? { ChannelCategory: summary.ChannelCategory } : {}),
        ...(summary.ChannelShape ? { ChannelShape: summary.ChannelShape } : {}),
        Tags: summary.Tags,
      };
    });
    setOutputParam(params, 'ThreadsJSON', enrichedRows);
    return { Success: true, ResultCode: 'SUCCESS', Message: `Found ${res.TotalCount} thread(s).` };
  }
}

@RegisterClass(BaseAction, 'Get Inbox Thread')
export class GetInboxThreadAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const provider = getProvider(params);
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().GetThread(provider, params.ContextUser, threadId, trusted.AgentID);
    if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
      return failAgentNotBound(params, res.BindingDenial);
    }
    if (!res.Thread) return fail('NOT_FOUND', 'Thread not found or access denied.');
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    const messageEntity = provider.EntityByName('MJ: Inbox Messages');
    const linkEntity = provider.EntityByName('MJ: Inbox Entity Links');
    // fls-guard: projected for params.ContextUser via ProjectEntityValuesForUser immediately below
    const rawThread = res.Thread.GetAll();
    // fls-guard: projected for params.ContextUser via ProjectEntityValueRowsForUser immediately below
    const rawMessages = res.Messages.map((m) => m.GetAll());
    // fls-guard: projected for params.ContextUser via ProjectEntityValueRowsForUser immediately below
    const rawLinks = res.Links.map((l) => l.GetAll());
    setOutputParam(params, 'ThreadJSON', {
      Thread: ProjectEntityValuesForUser(provider, threadEntity, rawThread, params.ContextUser) ?? rawThread,
      Messages: ProjectEntityValueRowsForUser(provider, messageEntity, rawMessages, params.ContextUser) ?? rawMessages,
      Links: ProjectEntityValueRowsForUser(provider, linkEntity, rawLinks, params.ContextUser) ?? rawLinks,
      Tags: res.Tags,
      AudienceHash: res.AudienceHash,
    });
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Thread retrieved.' };
  }
}

@RegisterClass(BaseAction, 'Draft Inbox Reply')
export class DraftInboxReplyAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().DraftReply(getProvider(params), params.ContextUser, {
      ThreadID: threadId,
      MessageKind: getParamValue<string>(params, 'MessageKind'),
      Instructions: getParamValue<string>(params, 'Instructions'),
      BodyPlainText: getParamValue<string>(params, 'BodyPlainText'),
      Subject: getParamValue<string>(params, 'Subject'),
      PersistDraft: true,
      TrustedAgentID: trusted.AgentID,
    });
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      return fail(res.ErrorCode ?? 'DRAFT_BLOCKED', res.ErrorMessage ?? 'Unable to generate draft.');
    }
    setOutputParam(params, 'DraftMessageID', res.DraftMessageID);
    setOutputParam(params, 'DraftBody', res.BodyPlainText ?? '');
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Draft created for human review.' };
  }
}

@RegisterClass(BaseAction, 'Send Inbox Message')
export class SendInboxMessageAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const svc = getActionInboxService();
    const rawKind = getParamValue<string>(params, 'MessageKind') ?? 'Original';
    const messageKind: MJInboxMessageEntity['MessageKind'] =
      rawKind === 'Reply' || rawKind === 'Reply All' || rawKind === 'Forward' || rawKind === 'Draft' ? rawKind : 'Original';
    const isReplyLike = messageKind === 'Reply' || messageKind === 'Reply All';

    let accountId = getParamValue<string>(params, 'AccountID')?.trim() || undefined;
    const threadId = getParamValue<string>(params, 'ThreadID')?.trim() || null;
    const subject = getParamValue<string>(params, 'Subject')?.trim() || '';
    const body = getParamValue<string>(params, 'BodyPlainText');
    const rawRecipients = getParamValue<unknown>(params, 'RecipientsJSON');

    // Trusted execution identity comes strictly from BaseAgent.StampActionContext,
    // NEVER from an LLM-supplied parameter.
    const trusted = extractTrustedAgentContext(params);

    const hasRecipients =
      rawRecipients !== undefined &&
      rawRecipients !== null &&
      !(typeof rawRecipients === 'string' && !rawRecipients.trim());

    if (!body || (!isReplyLike && (!subject || !hasRecipients)) || (isReplyLike && !threadId && !hasRecipients)) {
      return fail(
        'MISSING_PARAM',
        isReplyLike
          ? 'BodyPlainText is required for replies, along with either ThreadID or RecipientsJSON.'
          : 'RecipientsJSON, Subject, and BodyPlainText are required.',
      );
    }

    if (!accountId && !threadId) {
      const resolved = await svc.ResolveDefaultSendAccount(provider, params.ContextUser, trusted.AgentID, true);
      if (resolved.Status === 'not_bound') {
        return failAgentNotBound(params, resolved.Denial);
      }
      if (resolved.Status === 'resolved') {
        accountId = resolved.AccountID;
      } else if (resolved.Status === 'ambiguous') {
        return fail(
          'ACCOUNT_AMBIGUOUS',
          `AccountID is required because ${resolved.CandidateCount} active Inbox accounts are eligible for sending.`,
        );
      } else {
        return fail(
          'MISSING_PARAM',
          'AccountID is required (no active send-capable Inbox account found for the current user).',
        );
      }
    }

    let parsedRecipients: unknown;
    if (hasRecipients) {
      try {
        parsedRecipients = typeof rawRecipients === 'string' ? JSON.parse(rawRecipients) : rawRecipients;
      } catch {
        return fail('INVALID_RECIPIENTS', 'RecipientsJSON is not valid JSON.');
      }
    }

    // Await real persistence of the ActionExecutionLog row before storing its FK.
    const actionExecutionLogId = params.AwaitActionExecutionLog
      ? await params.AwaitActionExecutionLog()
      : (params.ActionExecutionLogID ?? null);

    const result = await svc.SendOrReply(provider, params.ContextUser, {
      AccountID: accountId,
      ThreadID: threadId,
      MessageKind: messageKind,
      Recipients: parsedRecipients,
      Subject: subject,
      BodyPlainText: body,
      TrustedAgentID: trusted.AgentID,
      TrustedAgentRunID: trusted.AgentRunID,
      ActionExecutionLogID: actionExecutionLogId,
      ForceAgentGovernance: true,
    });

    if (!result.Success) {
      if (result.ErrorCode === 'AGENT_NOT_BOUND' && result.BindingDenial) {
        return failAgentNotBound(params, result.BindingDenial);
      }
      return fail(result.ErrorCode ?? 'SEND_FAILED', result.ErrorMessage ?? 'Failed to queue or draft message.');
    }

    setOutputParam(params, 'Outcome', result.OutboxState);
    setOutputParam(params, 'MessageID', result.MessageID);
    if (result.ApprovalRequestID) {
      setOutputParam(params, 'ApprovalRequestID', result.ApprovalRequestID);
    }

    const msg =
      result.OutboxState === 'Pending Approval'
        ? 'Draft created and routed for human approval under active 3-tier governance policy.'
        : `Message ${result.OutboxState}.`;
    return {
      Success: true,
      ResultCode: result.OutboxState === 'Pending Approval' ? 'PENDING_APPROVAL' : 'SUCCESS',
      Message: msg,
    };
  }
}

@RegisterClass(BaseAction, 'Categorize & Tag Inbox Thread')
export class CategorizeAndTagInboxThreadAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const provider = getProvider(params);
    const svc = getActionInboxService();
    const trusted = extractTrustedAgentContext(params);
    const access = await svc.CheckThreadAgentBinding(provider, params.ContextUser, threadId, trusted.AgentID);
    if (access.Status === 'not_bound') return failAgentNotBound(params, access.Denial);
    if (access.Status === 'not_found') return fail('NOT_FOUND', 'Thread not found.');

    const patch: {
      TriageCategoryID?: string;
      TriagePriority?: MJInboxThreadEntity['TriagePriority'];
      TriageSummary?: string;
    } = {};
    const categoryName = getParamValue<string>(params, 'CategoryName');
    if (categoryName) {
      const cat = await svc.FindCategoryByName(provider, params.ContextUser, categoryName, access.IsSharedGrant);
      if (cat) patch.TriageCategoryID = cat.ID;
    }
    const normalizedPriority = normalizePriorityParam(getParamValue<unknown>(params, 'Priority'));
    if (normalizedPriority) {
      patch.TriagePriority = normalizedPriority;
    }
    const summary = getParamValue<string>(params, 'Summary');
    if (summary !== undefined) patch.TriageSummary = summary;

    const updated = await svc.UpdateAccessibleThread(provider, params.ContextUser, threadId, patch, trusted.AgentID);
    if (!updated.Success) {
      if (updated.ErrorCode === 'AGENT_NOT_BOUND' && updated.BindingDenial) {
        return failAgentNotBound(params, updated.BindingDenial);
      }
      return fail(updated.ErrorMessage === 'Thread not found.' ? 'NOT_FOUND' : 'SAVE_FAILED', updated.ErrorMessage ?? 'Failed to update thread.');
    }

    const tags = parseTagListParam(getParamValue<unknown>(params, 'Tags'));
    if (tags.length > 0) {
      await svc.ApplyNativeTags(provider, params.ContextUser, threadId, tags);
    }
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Thread categorized and tagged.' };
  }
}

@RegisterClass(BaseAction, 'Attach Inbox Message to Record')
export class AttachInboxMessageToRecordAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    const entityName = getParamValue<string>(params, 'TargetEntityName');
    const recordId = getParamValue<string>(params, 'TargetRecordID');
    if (!threadId || !entityName || !recordId) {
      return fail('MISSING_PARAM', 'ThreadID, TargetEntityName, and TargetRecordID are required.');
    }
    const provider = getProvider(params);
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) return fail('INVALID_ENTITY', `Entity '${entityName}' not found.`);

    const parseSpanArray = (raw: string | undefined, label: string): { Ok: true; Spans: RedactionSpan[] } | { Ok: false; Message: string } => {
      if (!raw || !raw.trim()) return { Ok: true, Spans: [] };
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
          return { Ok: false, Message: `${label} must be a JSON array.` };
        }
        for (let i = 0; i < parsed.length; i++) {
          if (!parsed[i] || typeof parsed[i] !== 'object' || Array.isArray(parsed[i])) {
            return { Ok: false, Message: `${label}[${i}] must be a redaction span object.` };
          }
        }
        return { Ok: true, Spans: parsed as RedactionSpan[] };
      } catch {
        return { Ok: false, Message: `${label} is not valid JSON.` };
      }
    };

    const bodySpans = parseSpanArray(getParamValue<string>(params, 'RedactionSpansJSON'), 'RedactionSpansJSON');
    if (bodySpans.Ok === false) return fail('INVALID_REDACTION_SPANS', bodySpans.Message);
    const subjectSpans = parseSpanArray(getParamValue<string>(params, 'SubjectRedactionSpansJSON'), 'SubjectRedactionSpansJSON');
    if (subjectSpans.Ok === false) return fail('INVALID_REDACTION_SPANS', subjectSpans.Message);

    const mode = getParamValue<string>(params, 'Mode') === 'Shared Snapshot' ? 'Shared Snapshot' : 'Private Link';
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().AttachToRecord(provider, params.ContextUser, {
      ThreadID: threadId,
      MessageID: getParamValue<string>(params, 'MessageID') ?? undefined,
      TargetEntityID: entityInfo.ID,
      TargetRecordID: recordId,
      Mode: mode,
      SinkDriverClass: getParamValue<string>(params, 'SinkDriverClass') ?? 'CoreInboxSnapshot',
      RedactionSpans: bodySpans.Spans,
      SubjectRedactionSpans: subjectSpans.Spans,
      // Never allow an agent/action caller to self-acknowledge Shared Snapshot pre-flight warnings.
      AcknowledgeWarnings: false,
      TrustedAgentID: trusted.AgentID,
    });
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      const errorMessage =
        res.ErrorMessage && /Non-blocking pre-flight warnings/i.test(res.ErrorMessage)
          ? 'Shared Snapshot has pre-flight warnings that require human review. Publish it from the Inbox UI so the user can review and acknowledge the warnings.'
          : (res.ErrorMessage ?? 'Failed to attach message.');
      return fail('ATTACH_FAILED', errorMessage);
    }
    setOutputParam(params, 'LinkID', res.LinkID);
    return { Success: true, ResultCode: 'SUCCESS', Message: `Attached as ${res.LinkKind}.` };
  }
}

@RegisterClass(BaseAction, 'Snooze or Archive Inbox Thread')
export class SnoozeOrArchiveInboxThreadAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    const op = getParamValue<string>(params, 'Operation');
    if (!threadId || !op) return fail('MISSING_PARAM', 'ThreadID and Operation are required.');

    let patch: Parameters<InboxService['UpdateAccessibleThread']>[3];
    switch (op) {
      case 'Archive':
        patch = { Status: 'Archived', IsArchived: true, SnoozedUntil: null };
        break;
      case 'Reopen':
        patch = { Status: 'Open', IsArchived: false, SnoozedUntil: null };
        break;
      case 'Snooze': {
        const validation = ParseAndValidateSnoozeUntil(getParamValue<string>(params, 'SnoozedUntil'));
        if (!validation.Success || !validation.Date) {
          return fail('INVALID_SNOOZE_UNTIL', validation.ErrorMessage ?? 'Invalid SnoozedUntil timestamp.');
        }
        patch = { Status: 'Snoozed', IsArchived: false, SnoozedUntil: validation.Date };
        break;
      }
      case 'MarkRead':
        patch = { IsRead: true, UnreadCount: 0 };
        break;
      case 'MarkUnread':
        patch = { IsRead: false };
        break;
      default:
        return fail('INVALID_OP', `Unsupported Operation '${op}'.`);
    }

    const trusted = extractTrustedAgentContext(params);
    const updated = await getActionInboxService().UpdateAccessibleThread(
      getProvider(params),
      params.ContextUser,
      threadId,
      patch,
      trusted.AgentID,
    );
    if (!updated.Success) {
      if (updated.ErrorCode === 'AGENT_NOT_BOUND' && updated.BindingDenial) {
        return failAgentNotBound(params, updated.BindingDenial);
      }
      return fail(updated.ErrorMessage === 'Thread not found.' ? 'NOT_FOUND' : 'SAVE_FAILED', updated.ErrorMessage ?? 'Failed to update thread.');
    }
    return { Success: true, ResultCode: 'SUCCESS', Message: `Applied '${op}'.` };
  }
}

function parseActionProposedRules(
  raw: unknown,
): { Ok: true; Rules: InboxProposedRuleSpec[] | undefined } | { Ok: false; Message: string } {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
    return { Ok: true, Rules: undefined };
  }
  try {
    const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) {
      return { Ok: false, Message: 'ProposedRulesJSON must be a JSON array of rule objects.' };
    }
    return { Ok: true, Rules: parsed as InboxProposedRuleSpec[] };
  } catch {
    return { Ok: false, Message: 'ProposedRulesJSON is not valid JSON.' };
  }
}

@RegisterClass(BaseAction, 'Simulate Inbox Triage Plan')
export class SimulateInboxTriagePlanAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const parsedRules = parseActionProposedRules(getParamValue<unknown>(params, 'ProposedRulesJSON'));
    if (parsedRules.Ok === false) return fail('INVALID_RULES', parsedRules.Message);

    const rawSampleSize = getParamValue<number | string>(params, 'SampleSize');
    const sampleSize = rawSampleSize !== undefined && rawSampleSize !== '' ? Number(rawSampleSize) : undefined;
    const includeAI = String(getParamValue<boolean | string>(params, 'IncludeAITriage') ?? 'false').toLowerCase() === 'true';
    const replaceUserRules = String(getParamValue<boolean | string>(params, 'ReplaceUserRules') ?? 'false').toLowerCase() === 'true';

    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().SimulateTriagePlan(getProvider(params), params.ContextUser, {
      ProposedRules: parsedRules.Rules,
      ReplaceUserRules: replaceUserRules,
      ProposedSteeringText: getParamValue<string>(params, 'ProposedSteeringText'),
      SampleSize: sampleSize,
      IncludeAITriage: includeAI,
      TrustedAgentID: trusted.AgentID,
    });
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      return fail('SIMULATE_FAILED', res.ErrorMessage ?? 'Triage plan simulation failed.');
    }
    setOutputParam(params, 'SimulationResultJSON', res);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Simulated plan across ${res.EvaluatedThreadCount} thread(s); ${res.ChangedThreadCount} would change.`,
    };
  }
}

@RegisterClass(BaseAction, 'Apply Inbox Triage Plan')
export class ApplyInboxTriagePlanAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const svc = getActionInboxService();
    const trusted = extractTrustedAgentContext(params);

    // Fail closed on unbound OAuth accounts BEFORE returning any rule-validation feedback.
    const fullBinding = await svc.CheckAgentFullInboxBinding(provider, params.ContextUser, trusted.AgentID);
    if (fullBinding.Allowed === false) {
      return failAgentNotBound(params, fullBinding.Denial);
    }

    const parsedRules = parseActionProposedRules(getParamValue<unknown>(params, 'ProposedRulesJSON'));
    if (parsedRules.Ok === false) return fail('INVALID_RULES', parsedRules.Message);

    const replaceUserRules = String(getParamValue<boolean | string>(params, 'ReplaceUserRules') ?? 'false').toLowerCase() === 'true';
    const res = await svc.ApplyTriagePlan(provider, params.ContextUser, {
      ProposedRules: parsedRules.Rules,
      ReplaceUserRules: replaceUserRules,
      ProposedSteeringText: getParamValue<string>(params, 'ProposedSteeringText'),
      Summary: getParamValue<string>(params, 'Summary'),
      TrustedAgentID: trusted.AgentID,
    });
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      return fail('APPLY_FAILED', res.ErrorMessage ?? 'Failed to apply triage plan.');
    }
    setOutputParam(params, 'PlanRevisionID', res.PlanRevisionID ?? '');
    setOutputParam(params, 'ApplyResultJSON', res);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Applied triage plan revision '${res.PlanRevisionID}'.`,
    };
  }
}

@RegisterClass(BaseAction, 'Rollback Inbox Triage Plan')
export class RollbackInboxTriagePlanAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const revisionId = getParamValue<string>(params, 'RevisionID');
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().RollbackTriagePlan(
      getProvider(params),
      params.ContextUser,
      revisionId,
      trusted.AgentID,
    );
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      return fail('ROLLBACK_FAILED', res.ErrorMessage ?? 'Failed to roll back triage plan.');
    }
    setOutputParam(params, 'RollbackResultJSON', res);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Rolled back triage plan revision '${res.RolledBackRevisionID}'.`,
    };
  }
}

@RegisterClass(BaseAction, 'Explain Inbox Thread Triage')
export class ExplainInboxThreadTriageAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().ExplainThreadTriage(
      getProvider(params),
      params.ContextUser,
      threadId,
      trusted.AgentID,
    );
    if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
      return failAgentNotBound(params, res.BindingDenial);
    }
    if (!res.Success || !res.Found) {
      return fail('NOT_FOUND', res.ErrorMessage ?? 'Thread not found or access denied.');
    }
    setOutputParam(params, 'ProvenanceJSON', res);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: 'Retrieved thread triage provenance.',
    };
  }
}

@RegisterClass(BaseAction, 'Execute Inbox Provider Action')
export class ExecuteInboxProviderActionAction extends BaseAction {
  public static readonly AuthorizesCaller = true;
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    const actionKey = getParamValue<string>(params, 'ActionKey');
    const semanticAlias = getParamValue<ProviderActionSemanticAlias>(params, 'SemanticAlias');
    if (!threadId || (!actionKey && !semanticAlias)) {
      return fail('MISSING_PARAM', 'ThreadID and either ActionKey or SemanticAlias are required.');
    }
    const rawParams = getParamValue<unknown>(params, 'ParamsJSON');
    let actionParams: Record<string, ProviderActionParamValue | ReadonlyArray<string>> | undefined;
    if (rawParams !== undefined && rawParams !== null && !(typeof rawParams === 'string' && !rawParams.trim())) {
      try {
        const parsed: unknown = typeof rawParams === 'string' ? JSON.parse(rawParams) : rawParams;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return fail('INVALID_PARAMS', 'ParamsJSON must be a JSON object.');
        }
        actionParams = parsed as Record<string, ProviderActionParamValue | ReadonlyArray<string>>;
      } catch {
        return fail('INVALID_PARAMS', 'ParamsJSON is not valid JSON.');
      }
    }
    // Agent/Action callers can never self-confirm ExternalBroadcast actions.
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().ExecuteProviderAction(getProvider(params), params.ContextUser, {
      ThreadID: threadId,
      MessageID: getParamValue<string>(params, 'MessageID'),
      ActionKey: actionKey,
      SemanticAlias: semanticAlias,
      Params: actionParams,
      ConfirmedByHuman: false,
      TrustedAgentID: trusted.AgentID,
    });
    if (!res.Success) {
      if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
        return failAgentNotBound(params, res.BindingDenial);
      }
      return fail(
        res.RequiresConfirmation ? 'CONFIRMATION_REQUIRED' : 'PROVIDER_ACTION_FAILED',
        res.ErrorMessage ?? 'Failed to execute provider action.',
      );
    }
    setOutputParam(params, 'ResultJSON', res);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Executed provider action '${res.ActionKey}'.`,
    };
  }
}

/** Default horizon (days) for deterministic Chief of Staff Inbox briefing summaries. */
const DEFAULT_INBOX_BRIEFING_HORIZON_DAYS = 2; // covers overnight and recent 48h inbox activity cleanly
/** Maximum horizon (days) allowed for Inbox briefing summaries. */
const MAX_INBOX_BRIEFING_HORIZON_DAYS = 30; // matches Assemble My Briefing HorizonDays upper bound
/** Default maximum thread highlights returned in a single Inbox briefing summary. */
const DEFAULT_INBOX_BRIEFING_MAX_ITEMS = 15; // keeps executive briefing payloads compact and high-signal
/** Maximum thread highlights returned in a single Inbox briefing summary. */
const MAX_INBOX_BRIEFING_ITEMS = 50; // bounds payload size for Assemble My Briefing contributor caps

function clampBriefingInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Deterministic zero-LLM Briefing contributor bound to the `Inbox Management` skill
 * (`AISkillAction.Role = 'Briefing'`). Runs strictly under `params.ContextUser` with full RLS,
 * FLS (`ProjectEntityValueRowsForUser`), and Agent Connected Account Binding enforcement so
 * Chief of Staff's morning `Assemble My Briefing` immediately reflects overnight background-synced
 * messages across Outlook, Teams, Gmail, Slack, Shared Mailboxes, and MJ Collaboration.
 */
@RegisterClass(BaseAction, 'Get Inbox Briefing Summary')
export class GetInboxBriefingSummaryAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const trusted = extractTrustedAgentContext(params);
    const activeAmbientAgentId = AgentExecutionContext?.Instance?.ActiveAgentID?.trim() || null;
    const effectiveTrustedAgentId = trusted.AgentID ?? activeAmbientAgentId;
    // H03: Fail closed if an agent run context exists without a trusted agent identity
    if (params.Context?.AgentRunID && !effectiveTrustedAgentId) {
      return fail('UNTRUSTED_AGENT_CONTEXT', 'Agent-originated briefing call is missing trusted AgentID.');
    }

    const horizonDays = clampBriefingInt(
      getParamValue<number | string>(params, 'HorizonDays'),
      DEFAULT_INBOX_BRIEFING_HORIZON_DAYS,
      1,
      MAX_INBOX_BRIEFING_HORIZON_DAYS,
    );
    const maxItems = clampBriefingInt(
      getParamValue<number | string>(params, 'MaxItems'),
      DEFAULT_INBOX_BRIEFING_MAX_ITEMS,
      1,
      MAX_INBOX_BRIEFING_ITEMS,
    );
    const svc = getActionInboxService();
    // R2-M09: Paginate across the full requested horizon (independent of MaxItems) with explicit truncation reporting.
    const BRIEFING_PAGE_SIZE = 250; // page size for multi-page horizon aggregation
    const MAX_BRIEFING_SCAN_THREADS = 10_000; // hard safety cap protecting memory on extreme mailboxes
    const [firstPage, channelsRes] = await Promise.all([
      svc.ListThreads(provider, params.ContextUser, {
        Status: 'Open',
        OrderBy: 'LastMessageAt DESC',
        StartRow: 0,
        Limit: BRIEFING_PAGE_SIZE,
        IncludeViewCounts: true,
        TrustedAgentID: effectiveTrustedAgentId,
      }),
      svc.ListChannels(provider, params.ContextUser, false, effectiveTrustedAgentId),
    ]);
    if (firstPage.ErrorCode === 'AGENT_NOT_BOUND' && firstPage.BindingDenial) {
      return failAgentNotBound(params, firstPage.BindingDenial);
    }
    if (channelsRes.ErrorCode === 'AGENT_NOT_BOUND' && channelsRes.BindingDenial) {
      return failAgentNotBound(params, channelsRes.BindingDenial);
    }

    const cutoffMs = Date.now() - horizonDays * 24 * 60 * 60 * 1000;
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    const channelCounts: Record<string, number> = {};
    let totalInHorizon = 0;
    let unreadInHorizon = 0;
    let urgentCount = 0;
    let highPriorityCount = 0;
    let needsReplyInHorizon = 0;
    const highlights: Array<Record<string, unknown>> = [];
    const seenThreadIds = new UUIDSet();
    let totalScanned = 0;
    let reachedBeforeHorizon = false;
    let hasIncompletePartitions = Boolean(firstPage.HasIncompletePartitions);
    let hasMoreRawAfterLoop = false;
    let currentPage = firstPage;
    let startRow = 0;

    while (true) {
      // fls-guard: projected for params.ContextUser via ProjectEntityValueRowsForUser immediately below
      const rawRows = currentPage.Threads.map((t) => t.GetAll());
      const projectedRows = ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, params.ContextUser) ?? rawRows;
      const summaryById = new UUIDMap<InboxThreadSummary>();
      for (const s of currentPage.ThreadSummaries) {
        if (s.ThreadID) summaryById.Set(s.ThreadID, s);
      }

      let pageOldestMs = Number.POSITIVE_INFINITY;
      let pageHasValidMs = false;
      for (const row of projectedRows) {
        const id = typeof row['ID'] === 'string' ? row['ID'] : '';
        if (id && seenThreadIds.Has(id)) continue;
        if (id) seenThreadIds.Add(id);

        const lastMsgRaw = row['LastMessageAt'];
        const lastMsgMs =
          lastMsgRaw instanceof Date
            ? lastMsgRaw.getTime()
            : typeof lastMsgRaw === 'string'
              ? Date.parse(lastMsgRaw)
              : Number.NaN;
        if (Number.isFinite(lastMsgMs)) {
          pageHasValidMs = true;
          if (lastMsgMs < pageOldestMs) pageOldestMs = lastMsgMs;
        }
        // R2-M09: Exclude rows missing valid LastMessageAt or older than the requested horizon
        if (!Number.isFinite(lastMsgMs) || lastMsgMs < cutoffMs) continue;

        totalInHorizon++;
        const summary = id ? summaryById.Get(id) : undefined;
        const isUnread = row['IsRead'] === false;
        const needsReply = Boolean(row['NeedsReply']);
        const priority = typeof row['TriagePriority'] === 'string' ? row['TriagePriority'] : null;
        const channelKind = summary?.SourceChannelKind ?? 'Email';
        channelCounts[channelKind] = (channelCounts[channelKind] ?? 0) + 1;
        if (isUnread) unreadInHorizon++;
        if (needsReply) needsReplyInHorizon++;
        if (priority === 'Urgent') urgentCount++;
        if (priority === 'High') highPriorityCount++;

        if (highlights.length < maxItems) {
          highlights.push({
            ThreadID: id,
            Subject: row['Subject'] ?? null,
            Snippet: row['Snippet'] ?? null,
            IsUnread: isUnread,
            NeedsReply: needsReply,
            Priority: priority,
            TriageSummary: row['TriageSummary'] ?? null,
            LastMessageAt: lastMsgRaw instanceof Date ? lastMsgRaw.toISOString() : (lastMsgRaw ?? null),
            SenderName: summary?.SenderName ?? null,
            SenderAddress: summary?.SenderAddress ?? null,
            SourceChannelKind: channelKind,
            ChannelDisplayName: summary?.ChannelDisplayName ?? null,
            Tags: summary?.Tags ?? [],
          });
        }
      }

      const pageRawCount =
        typeof currentPage.UnderlyingPageCount === 'number'
          ? currentPage.UnderlyingPageCount
          : currentPage.Threads.length;
      totalScanned += pageRawCount;
      const pageHasMoreRaw =
        typeof currentPage.HasMoreRawRows === 'boolean'
          ? currentPage.HasMoreRawRows
          : currentPage.Threads.length >= BRIEFING_PAGE_SIZE && startRow + BRIEFING_PAGE_SIZE < firstPage.TotalCount;
      if (currentPage.HasIncompletePartitions) {
        hasIncompletePartitions = true;
      }
      if (pageHasValidMs && pageOldestMs < cutoffMs) {
        reachedBeforeHorizon = true;
        break;
      }
      if (
        !pageHasMoreRaw ||
        totalScanned >= MAX_BRIEFING_SCAN_THREADS
      ) {
        hasMoreRawAfterLoop = pageHasMoreRaw;
        break;
      }
      startRow += BRIEFING_PAGE_SIZE;
      currentPage = await svc.ListThreads(provider, params.ContextUser, {
        Status: 'Open',
        OrderBy: 'LastMessageAt DESC',
        StartRow: startRow,
        Limit: BRIEFING_PAGE_SIZE,
        IncludeViewCounts: false,
        TrustedAgentID: effectiveTrustedAgentId,
      });
      if (currentPage.ErrorCode === 'AGENT_NOT_BOUND' && currentPage.BindingDenial) {
        return failAgentNotBound(params, currentPage.BindingDenial);
      }
      // R4-M07: Accumulate incomplete-partition failure state BEFORE breaking on an empty final page!
      if (currentPage.HasIncompletePartitions) {
        hasIncompletePartitions = true;
      }
      const nextRawCount =
        typeof currentPage.UnderlyingPageCount === 'number'
          ? currentPage.UnderlyingPageCount
          : currentPage.Threads.length;
      if (nextRawCount === 0 && !currentPage.HasMoreRawRows) {
        break;
      }
    }

    const horizonCountsTruncated =
      hasIncompletePartitions ||
      (!reachedBeforeHorizon && (hasMoreRawAfterLoop || totalScanned < firstPage.TotalCount));

    // H03: Explicitly project account rows through FLS for params.ContextUser (and exclude lease tokens)
    const accountEntity = provider.EntityByName('MJ: Inbox Accounts');
    const rawAccountRows: Record<string, unknown>[] = channelsRes.Accounts.map((a) => ({
      ID: a.ID,
      DisplayLabel: a.DisplayLabel,
      AddressOrHandle: a.AddressOrHandle,
      HealthStatus: a.HealthStatus,
      LastSyncedAt: a.LastSyncedAt,
      LastBackgroundSyncAt: a.LastBackgroundSyncAt,
    }));
    const projectedAccountRows =
      ProjectEntityValueRowsForUser(provider, accountEntity, rawAccountRows, params.ContextUser) ?? rawAccountRows;

    const accountsNeedingReauth = projectedAccountRows
      .filter((a) => a['HealthStatus'] === 'Reauth Required')
      .map((a) => ({
        AccountID: typeof a['ID'] === 'string' ? a['ID'] : '',
        DisplayLabel: typeof a['DisplayLabel'] === 'string' ? a['DisplayLabel'] : null,
        AddressOrHandle: typeof a['AddressOrHandle'] === 'string' ? a['AddressOrHandle'] : null,
        LastSyncedAt: a['LastSyncedAt'] instanceof Date ? a['LastSyncedAt'].toISOString() : (a['LastSyncedAt'] ?? null),
      }));

    // R2-M09: Separate verified successful sync freshness from attempted background sync timestamps.
    const latestSuccessfulSyncMs = projectedAccountRows.reduce((maxMs, acct) => {
      const candidate = acct['LastSyncedAt'];
      const ms = candidate instanceof Date ? candidate.getTime() : candidate ? Date.parse(String(candidate)) : Number.NaN;
      return Number.isFinite(ms) && ms > maxMs ? ms : maxMs;
    }, 0);
    const latestAttemptMs = projectedAccountRows.reduce((maxMs, acct) => {
      let best = maxMs;
      for (const candidate of [acct['LastBackgroundSyncAt'], acct['LastSyncedAt']]) {
        const ms = candidate instanceof Date ? candidate.getTime() : candidate ? Date.parse(String(candidate)) : Number.NaN;
        if (Number.isFinite(ms) && ms > best) best = ms;
      }
      return best;
    }, 0);

    const latestSuccessfulSyncIso = latestSuccessfulSyncMs > 0 ? new Date(latestSuccessfulSyncMs).toISOString() : null;
    const latestAttemptIso = latestAttemptMs > 0 ? new Date(latestAttemptMs).toISOString() : null;

    const payload = {
      HorizonDays: horizonDays,
      TotalOpenThreads: firstPage.TotalCount,
      TotalOpenInHorizon: totalInHorizon,
      HorizonCountsTruncated: horizonCountsTruncated,
      UnreadInHorizon: unreadInHorizon,
      UrgentCount: urgentCount,
      HighPriorityCount: highPriorityCount,
      NeedsReplyCount: needsReplyInHorizon,
      CountsByChannel: channelCounts,
      LatestAccountSyncAt: latestSuccessfulSyncIso,
      LatestSuccessfulAccountSyncAt: latestSuccessfulSyncIso,
      LatestAccountSyncAttemptAt: latestAttemptIso,
      AccountsNeedingReauth: accountsNeedingReauth,
      RecentHighlights: highlights,
    };

    setOutputParam(params, 'BriefingSummaryJSON', payload);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: JSON.stringify(payload),
    };
  }
}
