import { RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
  Metadata,
  ProjectEntityValueRowsForUser,
  ProjectEntityValuesForUser,
  type IMetadataProvider,
} from '@memberjunction/core';
import type { MJInboxMessageEntity, MJInboxThreadEntity } from '@memberjunction/core-entities';
import type { RedactionSpan } from '../promotion/promotion-service.js';
import { InboxService, ParseAndValidateSnoozeUntil } from '../engine/inbox-service.js';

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
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    // fls-guard: projected for params.ContextUser via ProjectEntityValueRowsForUser immediately below
    const rawRows = res.Threads.map((t) => t.GetAll());
    setOutputParam(
      params,
      'ThreadsJSON',
      ProjectEntityValueRowsForUser(provider, threadEntity, rawRows, params.ContextUser) ?? rawRows,
    );
    return { Success: true, ResultCode: 'SUCCESS', Message: `Found ${res.TotalCount} thread(s).` };
  }
}

@RegisterClass(BaseAction, 'Get Inbox Thread')
export class GetInboxThreadAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const provider = getProvider(params);
    const res = await getActionInboxService().GetThread(provider, params.ContextUser, threadId);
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const res = await getActionInboxService().DraftReply(getProvider(params), params.ContextUser, {
      ThreadID: threadId,
      MessageKind: getParamValue<string>(params, 'MessageKind'),
      Instructions: getParamValue<string>(params, 'Instructions'),
      PersistDraft: true,
    });
    if (!res.Success) {
      return fail(res.ErrorCode ?? 'DRAFT_BLOCKED', res.ErrorMessage ?? 'Unable to generate draft.');
    }
    setOutputParam(params, 'DraftMessageID', res.DraftMessageID);
    setOutputParam(params, 'DraftBody', res.BodyPlainText ?? '');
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
    const svc = getActionInboxService();
    const access = await svc.LoadAccessibleThread(provider, params.ContextUser, threadId);
    if (!access) return fail('NOT_FOUND', 'Thread not found.');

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
    const priority = getParamValue<string>(params, 'Priority');
    if (priority === 'Urgent' || priority === 'High' || priority === 'Normal' || priority === 'Low') {
      patch.TriagePriority = priority;
    }
    const summary = getParamValue<string>(params, 'Summary');
    if (summary !== undefined) patch.TriageSummary = summary;

    const updated = await svc.UpdateAccessibleThread(provider, params.ContextUser, threadId, patch);
    if (!updated.Success) {
      return fail(updated.ErrorMessage === 'Thread not found.' ? 'NOT_FOUND' : 'SAVE_FAILED', updated.ErrorMessage ?? 'Failed to update thread.');
    }

    const tags = getParamValue<string[]>(params, 'Tags');
    if (Array.isArray(tags) && tags.length > 0) {
      await svc.ApplyNativeTags(provider, params.ContextUser, threadId, tags);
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
      // Never allow an agent/action caller to self-acknowledge Shared Snapshot pre-flight warnings.
      AcknowledgeWarnings: false,
    });
    if (!res.Success) {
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

    const updated = await getActionInboxService().UpdateAccessibleThread(
      getProvider(params),
      params.ContextUser,
      threadId,
      patch,
    );
    if (!updated.Success) {
      return fail(updated.ErrorMessage === 'Thread not found.' ? 'NOT_FOUND' : 'SAVE_FAILED', updated.ErrorMessage ?? 'Failed to update thread.');
    }
    return { Success: true, ResultCode: 'SUCCESS', Message: `Applied '${op}'.` };
  }
}
