import { randomUUID } from 'node:crypto';
import { RegisterClass, EscapeSQLString } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { Metadata, RunView, type IMetadataProvider } from '@memberjunction/core';
import type { MJInboxMessageEntity, MJInboxThreadEntity } from '@memberjunction/core-entities';
import { LoadAndResolveEffectiveInboxPolicy } from '../governance/governance-policy-engine.js';
import type { RedactionSpan } from '../promotion/promotion-service.js';
import { NormalizeCanonicalText } from '../crypto/inbox-crypto.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { BuildCanonicalReplyAudience } from '../registries/base-channel-provider.js';
import { InboxService } from '../engine/inbox-service.js';

let cachedActionInboxService: InboxService | null = null;

function getActionInboxService(): InboxService {
  if (!cachedActionInboxService) {
    cachedActionInboxService = new InboxService();
  }
  return cachedActionInboxService;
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

@RegisterClass(BaseAction, 'Search Inbox Messages')
export class SearchInboxMessagesAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const res = await getActionInboxService().Search(provider, params.ContextUser, {
      Query: getParamValue<string>(params, 'Query'),
      Status: getParamValue<string>(params, 'Status'),
      CategoryID: getParamValue<string>(params, 'CategoryID'),
      Limit: Number(getParamValue<number | string>(params, 'Limit') ?? 25),
    });
    // fls-guard: loaded as the caller; width follows its user
    setOutputParam(params, 'ThreadsJSON', res.Threads.map((t) => t.GetAll()));
    return { Success: true, ResultCode: 'SUCCESS', Message: `Found ${res.TotalCount} thread(s).` };
  }
}

@RegisterClass(BaseAction, 'Get Inbox Thread')
export class GetInboxThreadAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const res = await getActionInboxService().GetThread(getProvider(params), params.ContextUser, threadId);
    if (!res.Thread) return fail('NOT_FOUND', 'Thread not found or access denied.');
    setOutputParam(params, 'ThreadJSON', {
      // fls-guard: loaded as the caller; width follows its user
      Thread: res.Thread.GetAll(),
      // fls-guard: loaded as the caller; width follows its user
      Messages: res.Messages.map((m) => m.GetAll()),
      // fls-guard: loaded as the caller; width follows its user
      Links: res.Links.map((l) => l.GetAll()),
      Tags: res.Tags,
      AudienceHash: res.AudienceHash,
    });
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Thread retrieved.' };
  }
}

@RegisterClass(BaseAction, 'Draft Inbox Reply')
export class DraftInboxReplyAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const provider = getProvider(params);
    const svc = getActionInboxService();
    const data = await svc.GetThread(provider, params.ContextUser, threadId);
    if (!data.Thread) return fail('NOT_FOUND', 'Thread not found.');

    // Always resolve principal's department server-side.
    const policy = await LoadAndResolveEffectiveInboxPolicy(provider, params.ContextUser);
    const history = data.Messages.map((m) => `[${m.SenderName ?? m.SenderAddress ?? 'Sender'}]: ${m.BodyPlainText ?? ''}`).join('\n---\n');
    const draft = await svc.AIService.GenerateDraftReply(provider, params.ContextUser, policy, {
      ChannelKind: data.Messages[data.Messages.length - 1]?.SourceChannelKind ?? 'Email',
      MessageKind: getParamValue<string>(params, 'MessageKind') ?? 'Reply',
      IsExternalAudience: data.Thread.IsExternalAudience,
      Subject: data.Thread.Subject ?? '',
      Instructions: getParamValue<string>(params, 'Instructions'),
      ThreadHistory: history,
    });
    if (!draft.Success) return fail('DRAFT_BLOCKED', draft.ErrorMessage ?? 'Unable to generate draft.');

    const requestedKind = getParamValue<string>(params, 'MessageKind') ?? 'Reply';
    const intendedKind: MJInboxMessageEntity['MessageKind'] =
      requestedKind === 'Reply All' || requestedKind === 'Forward' || requestedKind === 'Original'
        ? requestedKind
        : 'Reply';
    const canonicalRecipients = BuildCanonicalReplyAudience(
      data.Messages,
      intendedKind,
      params.ContextUser.Email,
      [],
      policy.EffectivePolicy.InternalDomains,
    );
    const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', params.ContextUser);
    msg.ThreadID = data.Thread.ID;
    msg.AccountID = data.Thread.AccountID;
    msg.OwnerUserID = params.ContextUser.ID;
    msg.ProviderMessageID = `draft-${randomUUID()}`;
    msg.Direction = 'Outbound';
    // Preserve intended Reply / Reply All / Forward kind on drafts instead of collapsing to 'Draft' (N-7).
    msg.MessageKind = intendedKind;
    msg.SourceChannelKind = data.Messages[data.Messages.length - 1]?.SourceChannelKind ?? 'Email';
    msg.AuthoredBy = 'Agent Draft Unedited';
    msg.RecipientsJSON = JSON.stringify(canonicalRecipients);
    msg.Subject = NormalizeCanonicalText(draft.Subject ?? `Re: ${data.Thread.Subject ?? ''}`);
    msg.BodyPlainText = NormalizeCanonicalText(draft.BodyPlainText ?? '');
    msg.IsDraft = true;
    msg.IsRead = true;
    msg.OutboxState = 'None';
    const draftSaved = await RunInInboxServerWriteScope(params.ContextUser.ID, ['MJ: Inbox Messages'], () => msg.Save());
    if (!draftSaved) {
      return fail('SAVE_FAILED', msg.LatestResult?.CompleteMessage ?? 'Failed to persist draft.');
    }

    setOutputParam(params, 'DraftMessageID', msg.ID);
    setOutputParam(params, 'DraftBody', msg.BodyPlainText);
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Draft created for human review.' };
  }
}

@RegisterClass(BaseAction, 'Send Inbox Message')
export class SendInboxMessageAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const accountId = getParamValue<string>(params, 'AccountID');
    const subject = getParamValue<string>(params, 'Subject');
    const body = getParamValue<string>(params, 'BodyPlainText');
    const rawRecipients = getParamValue<unknown>(params, 'RecipientsJSON');
    if (!accountId || !subject || !body || rawRecipients === undefined) {
      return fail('MISSING_PARAM', 'AccountID, RecipientsJSON, Subject, and BodyPlainText are required.');
    }

    let parsedRecipients: unknown;
    try {
      parsedRecipients = typeof rawRecipients === 'string' ? JSON.parse(rawRecipients) : rawRecipients;
    } catch {
      return fail('INVALID_RECIPIENTS', 'RecipientsJSON is not valid JSON.');
    }

    const rawKind = getParamValue<string>(params, 'MessageKind') ?? 'Original';
    const messageKind: MJInboxMessageEntity['MessageKind'] =
      rawKind === 'Reply' || rawKind === 'Reply All' || rawKind === 'Forward' || rawKind === 'Draft' ? rawKind : 'Original';

    // Trusted execution identity comes strictly from BaseAgent.StampActionContext,
    // NEVER from an LLM-supplied parameter.
    const trusted = extractTrustedAgentContext(params);

    // Await real persistence of the ActionExecutionLog row before storing its FK.
    const actionExecutionLogId = params.AwaitActionExecutionLog
      ? await params.AwaitActionExecutionLog()
      : (params.ActionExecutionLogID ?? null);

    const result = await getActionInboxService().SendOrReply(getProvider(params), params.ContextUser, {
      AccountID: accountId,
      ThreadID: getParamValue<string>(params, 'ThreadID') ?? null,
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
      return fail('SEND_FAILED', result.ErrorMessage ?? 'Failed to queue or draft message.');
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const provider = getProvider(params);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(params.ContextUser.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      params.ContextUser,
    );
    if (!res.Success || res.Results.length === 0) return fail('NOT_FOUND', 'Thread not found.');
    const thread = res.Results[0];

    const categoryName = getParamValue<string>(params, 'CategoryName');
    const svc = getActionInboxService();
    if (categoryName) {
      const cat = await svc.FindCategoryByName(provider, params.ContextUser, categoryName);
      if (cat) thread.TriageCategoryID = cat.ID;
    }
    const priority = getParamValue<string>(params, 'Priority');
    if (priority === 'Urgent' || priority === 'High' || priority === 'Normal' || priority === 'Low') {
      thread.TriagePriority = priority;
    }
    const summary = getParamValue<string>(params, 'Summary');
    if (summary !== undefined) thread.TriageSummary = summary;
    if (!(await thread.Save())) {
      return fail('SAVE_FAILED', thread.LatestResult?.CompleteMessage ?? 'Failed to update thread.');
    }

    const tags = getParamValue<string[]>(params, 'Tags');
    if (Array.isArray(tags) && tags.length > 0) {
      await svc.ApplyNativeTags(provider, params.ContextUser, thread.ID, tags);
    }
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Thread categorized and tagged.' };
  }
}

@RegisterClass(BaseAction, 'Attach Inbox Message to Record')
export class AttachInboxMessageToRecordAction extends BaseAction {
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

    const acknowledgeWarningsRaw = getParamValue<boolean | string>(params, 'AcknowledgeWarnings');
    const acknowledgeWarnings = acknowledgeWarningsRaw === true || acknowledgeWarningsRaw === 'true';

    const mode = getParamValue<string>(params, 'Mode') === 'Shared Snapshot' ? 'Shared Snapshot' : 'Private Link';
    const res = await getActionInboxService().AttachToRecord(provider, params.ContextUser, {
      ThreadID: threadId,
      MessageID: getParamValue<string>(params, 'MessageID') ?? undefined,
      TargetEntityID: entityInfo.ID,
      TargetRecordID: recordId,
      Mode: mode,
      SinkDriverClass: getParamValue<string>(params, 'SinkDriverClass') ?? 'CoreInboxSnapshot',
      RedactionSpans: bodySpans.Spans,
      SubjectRedactionSpans: subjectSpans.Spans,
      AcknowledgeWarnings: acknowledgeWarnings,
    });
    if (!res.Success) return fail('ATTACH_FAILED', res.ErrorMessage ?? 'Failed to attach message.');
    setOutputParam(params, 'LinkID', res.LinkID);
    return { Success: true, ResultCode: 'SUCCESS', Message: `Attached as ${res.LinkKind}.` };
  }
}

@RegisterClass(BaseAction, 'Snooze or Archive Inbox Thread')
export class SnoozeOrArchiveInboxThreadAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    const op = getParamValue<string>(params, 'Operation');
    if (!threadId || !op) return fail('MISSING_PARAM', 'ThreadID and Operation are required.');
    const provider = getProvider(params);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(params.ContextUser.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      params.ContextUser,
    );
    if (!res.Success || res.Results.length === 0) return fail('NOT_FOUND', 'Thread not found.');
    const thread = res.Results[0];

    switch (op) {
      case 'Archive':
        thread.Status = 'Archived';
        thread.IsArchived = true;
        thread.SnoozedUntil = null;
        break;
      case 'Reopen':
        thread.Status = 'Open';
        thread.IsArchived = false;
        thread.SnoozedUntil = null;
        break;
      case 'Snooze': {
        const until = getParamValue<string>(params, 'SnoozedUntil');
        thread.Status = 'Snoozed';
        thread.IsArchived = false;
        thread.SnoozedUntil = until ? new Date(until) : null;
        break;
      }
      case 'MarkRead':
        thread.IsRead = true;
        thread.UnreadCount = 0;
        break;
      case 'MarkUnread':
        thread.IsRead = false;
        thread.UnreadCount = Math.max(1, thread.UnreadCount);
        break;
      default:
        return fail('INVALID_OP', `Unsupported Operation '${op}'.`);
    }

    return (await thread.Save())
      ? { Success: true, ResultCode: 'SUCCESS', Message: `Applied '${op}'.` }
      : fail('SAVE_FAILED', thread.LatestResult?.CompleteMessage ?? 'Failed to update thread.');
  }
}
