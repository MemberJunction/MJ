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
import type {
  ProviderActionParamValue,
  ProviderActionSemanticAlias,
} from '../registries/base-channel-provider.js';
import type { InboxProposedRuleSpec } from '../engine/inbox-triage-workflow-helpers.js';
import type { InboxAgentBindingDenial } from '../engine/inbox-agent-binding-gate.js';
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const provider = getProvider(params);
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().Search(provider, params.ContextUser, {
      AccountID: getParamValue<string>(params, 'AccountID'),
      Query: getParamValue<string>(params, 'Query'),
      Status: getParamValue<string>(params, 'Status'),
      CategoryID: getParamValue<string>(params, 'CategoryID'),
      Limit: Number(getParamValue<number | string>(params, 'Limit') ?? 25),
      TrustedAgentID: trusted.AgentID,
    });
    if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
      return failAgentNotBound(params, res.BindingDenial);
    }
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const threadId = getParamValue<string>(params, 'ThreadID');
    if (!threadId) return fail('MISSING_PARAM', 'ThreadID is required.');
    const trusted = extractTrustedAgentContext(params);
    const res = await getActionInboxService().DraftReply(getProvider(params), params.ContextUser, {
      ThreadID: threadId,
      MessageKind: getParamValue<string>(params, 'MessageKind'),
      Instructions: getParamValue<string>(params, 'Instructions'),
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
    const priority = getParamValue<string>(params, 'Priority');
    if (priority === 'Urgent' || priority === 'High' || priority === 'Normal' || priority === 'Low') {
      patch.TriagePriority = priority;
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const parsedRules = parseActionProposedRules(getParamValue<unknown>(params, 'ProposedRulesJSON'));
    if (parsedRules.Ok === false) return fail('INVALID_RULES', parsedRules.Message);

    const replaceUserRules = String(getParamValue<boolean | string>(params, 'ReplaceUserRules') ?? 'false').toLowerCase() === 'true';
    const res = await getActionInboxService().ApplyTriagePlan(getProvider(params), params.ContextUser, {
      ProposedRules: parsedRules.Rules,
      ReplaceUserRules: replaceUserRules,
      ProposedSteeringText: getParamValue<string>(params, 'ProposedSteeringText'),
      Summary: getParamValue<string>(params, 'Summary'),
    });
    if (!res.Success) {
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
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    if (!params.ContextUser) return fail('MISSING_USER', 'ContextUser is required.');
    const revisionId = getParamValue<string>(params, 'RevisionID');
    const res = await getActionInboxService().RollbackTriagePlan(
      getProvider(params),
      params.ContextUser,
      revisionId,
    );
    if (!res.Success) {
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
