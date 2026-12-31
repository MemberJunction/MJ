import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CompositeKey, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
  ApplyInboxTriagePlanAction,
  CategorizeAndTagInboxThreadAction,
  DraftInboxReplyAction,
  INBOX_HMAC_SECRET_ENV,
  InboxAIService,
  InboxService,
  LoadInboxServer,
  RollbackInboxTriagePlanAction,
  SearchInboxMessagesAction,
  SendInboxMessageAction,
} from '../index.js';

LoadInboxServer();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

const TEST_SECRET = 'inbox-skill-unit-test-hmac-secret-v1';
const USER_ID = '31000000-0000-4000-8000-000000000001';
const AGENT_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_RUN_ID = '92000000-0000-4000-8000-000000000001';
const CH_EMAIL_ID = '41000000-0000-4000-8000-000000000001';
const CH_TEAMS_ID = '41000000-0000-4000-8000-000000000002';
const ACCT_EMAIL_ID = '51000000-0000-4000-8000-000000000001';
const ACCT_TEAMS_ID = '51000000-0000-4000-8000-000000000002';
const THR_EMAIL_ID = '61000000-0000-4000-8000-000000000001';
const THR_TEAMS_ID = '61000000-0000-4000-8000-000000000002';
const MSG_EMAIL_ID = '71000000-0000-4000-8000-000000000001';
const MSG_TEAMS_ID = '71000000-0000-4000-8000-000000000002';
const ENTITY_THREADS_ID = '81000000-0000-4000-8000-000000000001';
const TAG_URGENT_ID = '82000000-0000-4000-8000-000000000001';

interface FakeRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  GetAll?: () => Record<string, unknown>;
}

function makeUser(): UserInfo {
  const user: Record<string, unknown> = {
    ID: USER_ID,
    Name: 'Morgan Vance',
    Email: 'morgan@meridian-assoc.example',
    Type: 'User',
    IsActive: true,
    UserRoles: [],
  };
  Object.defineProperty(user, 'IsOwner', { get: () => false, enumerable: true });
  return user as unknown as UserInfo;
}

function makeProvider(tables: Record<string, FakeRow[]>): IMetadataProvider {
  let seq = 1;
  const entities = [
    {
      ID: ENTITY_THREADS_ID,
      Name: 'MJ: Inbox Threads',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      Fields: [{ Name: 'ID' }, { Name: 'Subject' }, { Name: 'Snippet' }],
      CheckPermissions: () => true,
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetDeniedReadFields: () => new Set<string>(),
    },
    {
      ID: '81000000-0000-4000-8000-000000000002',
      Name: 'MJ: Inbox Messages',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      Fields: [{ Name: 'ID' }, { Name: 'Subject' }, { Name: 'BodyPlainText' }, { Name: 'SenderName' }, { Name: 'SenderAddress' }],
      CheckPermissions: () => true,
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetDeniedReadFields: () => new Set<string>(),
    },
  ];

  const decorate = (entityName: string, row: FakeRow): FakeRow => {
    const bucket = (tables[entityName] ??= []);
    Object.defineProperty(row, 'PrimaryKey', { get: () => CompositeKey.FromID(row.ID), configurable: true });
    Object.defineProperty(row, 'CheckPermissions', { value: () => true, configurable: true });
    Object.defineProperty(row, 'InnerLoad', {
      value: async (key: CompositeKey) => {
        const target = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
        const found = bucket.find((r) => String(r.ID).toLowerCase() === target);
        if (!found) return false;
        for (const [k, v] of Object.entries(found)) {
          if (typeof v !== 'function') row[k] = v;
        }
        return true;
      },
      configurable: true,
    });
    Object.defineProperty(row, 'LoadFromData', {
      value: async (data: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(data)) {
          row[k] = v;
        }
        return true;
      },
      configurable: true,
    });
    row.GetAll = () => {
      const plain: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (typeof v !== 'function') plain[k] = v;
      }
      return plain;
    };
    row.Save = async () => {
      const idx = bucket.findIndex((r) => String(r.ID).toLowerCase() === String(row.ID).toLowerCase());
      if (idx >= 0) bucket[idx] = row;
      else bucket.push(row);
      return true;
    };
    return row;
  };

  for (const [entityName, rows] of Object.entries(tables)) {
    for (const r of rows) decorate(entityName, r);
  }

  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    GetEntityObject: async (entityName: string) => {
      const rec: FakeRow = { ID: `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}` };
      return decorate(entityName, rec);
    },
    RunView: async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
      const rows = [...(tables[params.EntityName] ?? [])];
      const f = (params.ExtraFilter ?? '').trim();
      let filtered = rows;
      if (f) {
        const idEq = f.match(/(?:^|\s|\()ID\s*=\s*'([^']+)'/i);
        if (idEq) filtered = filtered.filter((r) => String(r.ID).toLowerCase() === idEq[1].toLowerCase());
        const idIn = f.match(/\bID\s+IN\s*\(([^)]+)\)/i);
        if (idIn) {
          const allowed = new Set(idIn[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()));
          filtered = filtered.filter((r) => allowed.has(String(r.ID).toLowerCase()));
        }
        const ownerEq = f.match(/OwnerUserID\s*=\s*'([^']+)'/i);
        if (ownerEq) filtered = filtered.filter((r) => String(r.OwnerUserID ?? '').toLowerCase() === ownerEq[1].toLowerCase());
        const thrEq = f.match(/\bThreadID\s*=\s*'([^']+)'/i);
        if (thrEq) filtered = filtered.filter((r) => String(r.ThreadID ?? '').toLowerCase() === thrEq[1].toLowerCase());
        const thrIn = f.match(/\bThreadID\s+IN\s*\(([^)]+)\)/i);
        if (thrIn) {
          const allowed = new Set(thrIn[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()));
          filtered = filtered.filter((r) => allowed.has(String(r.ThreadID ?? '').toLowerCase()));
        }
        const priEq = f.match(/TriagePriority\s*=\s*'([^']+)'/i);
        if (priEq) filtered = filtered.filter((r) => String(r.TriagePriority ?? '') === priEq[1]);
        if (/IsRead\s*=\s*0/i.test(f)) filtered = filtered.filter((r) => r.IsRead === false || r.IsRead === 0);
        if (/IsActive\s*=\s*1/i.test(f)) filtered = filtered.filter((r) => r.IsActive !== false);
        const scopeEq = f.match(/AccountScope\s*=\s*'([^']+)'/i);
        if (scopeEq) filtered = filtered.filter((r) => String(r.AccountScope ?? '') === scopeEq[1]);
        if (/DeletionState\s*=\s*'Active'/i.test(f)) filtered = filtered.filter((r) => r.DeletionState === 'Active');
        const nameEq = f.match(/(?:^|\s|\()Name\s*=\s*'([^']+)'/i);
        if (nameEq) filtered = filtered.filter((r) => String(r.Name ?? '').toLowerCase() === nameEq[1].toLowerCase());
        const tagIdEq = f.match(/TagID\s*=\s*'([^']+)'/i);
        if (tagIdEq) filtered = filtered.filter((r) => String(r.TagID ?? '').toLowerCase() === tagIdEq[1].toLowerCase());
        const entEq = f.match(/EntityID\s*=\s*'([^']+)'/i);
        if (entEq) filtered = filtered.filter((r) => String(r.EntityID ?? '').toLowerCase() === entEq[1].toLowerCase());
        const recIn = f.match(/RecordID\s+IN\s*\(([^)]+)\)/i);
        if (recIn) {
          const allowed = new Set(recIn[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()));
          filtered = filtered.filter((r) => allowed.has(String(r.RecordID ?? '').toLowerCase()));
        }
        const recEq = f.match(/RecordID\s*=\s*'([^']+)'/i);
        if (recEq) filtered = filtered.filter((r) => String(r.RecordID ?? '').toLowerCase() === recEq[1].toLowerCase());
        const accIn = f.match(/AccountID\s+IN\s*\(([^)]+)\)/i);
        if (accIn) {
          const allowed = new Set(accIn[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()));
          filtered = filtered.filter((r) => allowed.has(String(r.AccountID ?? '').toLowerCase()));
        }
        const acctEq = f.match(/AccountID\s*=\s*'([^']+)'/i);
        if (acctEq) filtered = filtered.filter((r) => String(r.AccountID ?? '').toLowerCase() === acctEq[1].toLowerCase());
        const likeMatch = f.match(/LIKE\s+'%([^%']+)%'/i);
        if (likeMatch) {
          const q = likeMatch[1].toLowerCase();
          filtered = filtered.filter(
            (r) =>
              String(r.Subject ?? '').toLowerCase().includes(q) ||
              String(r.Snippet ?? '').toLowerCase().includes(q) ||
              String(r.BodyPlainText ?? '').toLowerCase().includes(q) ||
              String(r.SenderName ?? '').toLowerCase().includes(q) ||
              String(r.SenderAddress ?? '').toLowerCase().includes(q),
          );
        }
      }
      if (params.MaxRows && filtered.length > params.MaxRows) {
        filtered = filtered.slice(0, params.MaxRows);
      }
      return { Success: true, Results: filtered, TotalRowCount: filtered.length };
    },
  } as unknown as IMetadataProvider;
}

function makeBaseTables(overrides?: { AllowAgentDrafting?: boolean }): Record<string, FakeRow[]> {
  return {
    'MJ: Inbox Channel Types': [
      { ID: CH_EMAIL_ID, Name: 'OutlookGraph', DisplayName: 'Outlook Email', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', Category: 'First Party', IsActive: true },
      { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DisplayName: 'Microsoft Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', Category: 'First Party', IsActive: true },
    ],
    'MJ: Inbox Accounts': [
      {
        ID: ACCT_EMAIL_ID,
        ChannelTypeID: CH_EMAIL_ID,
        OwnerUserID: USER_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Work Email',
        AddressOrHandle: 'morgan@meridian-assoc.example',
        UserConnectedAccountID: null,
        IsActive: true,
      },
      {
        ID: ACCT_TEAMS_ID,
        ChannelTypeID: CH_TEAMS_ID,
        OwnerUserID: USER_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Teams Executive Chat',
        AddressOrHandle: 'morgan@meridian-assoc.example',
        UserConnectedAccountID: null,
        IsActive: true,
      },
    ],
    'MJ: Inbox Threads': [
      {
        ID: THR_EMAIL_ID,
        AccountID: ACCT_EMAIL_ID,
        OwnerUserID: USER_ID,
        ProviderThreadID: 'eml-1',
        Subject: 'Sponsor keynote confirmation needed',
        Snippet: 'Please confirm keynote slot by 3pm',
        Status: 'Open',
        TriagePriority: 'Urgent',
        IsRead: false,
        UnreadCount: 1,
        IsExternalAudience: true,
        DeletionState: 'Active',
        LastMessageAt: new Date('2026-12-28T15:00:00.000Z'),
      },
      {
        ID: THR_TEAMS_ID,
        AccountID: ACCT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderThreadID: 'tms-1',
        Subject: 'AV soundcheck moved to 2pm',
        Snippet: 'Ballroom B mic check moved up',
        Status: 'Open',
        TriagePriority: 'Normal',
        IsRead: true,
        UnreadCount: 0,
        IsExternalAudience: false,
        DeletionState: 'Active',
        LastMessageAt: new Date('2026-12-28T14:00:00.000Z'),
      },
    ],
    'MJ: Inbox Messages': [
      {
        ID: MSG_EMAIL_ID,
        ThreadID: THR_EMAIL_ID,
        AccountID: ACCT_EMAIL_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: 'eml-msg-1',
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Email',
        SenderName: 'Elena Alvarez',
        SenderAddress: 'elena@sponsor-corp.example',
        RecipientsJSON: JSON.stringify([{ Address: 'morgan@meridian-assoc.example', Role: 'To', IsExternal: false }]),
        Subject: 'Sponsor keynote confirmation needed',
        BodyPlainText: 'Hi Morgan, can you confirm our platinum sponsor keynote slot today?',
        IsDraft: false,
        OutboxState: 'None',
        ReceivedAt: new Date('2026-12-28T15:00:00.000Z'),
      },
      {
        ID: MSG_TEAMS_ID,
        ThreadID: THR_TEAMS_ID,
        AccountID: ACCT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: 'tms-msg-1',
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Teams',
        SenderName: 'Devon Park',
        SenderAddress: 'devon@meridian-assoc.example',
        RecipientsJSON: JSON.stringify([{ Address: 'morgan@meridian-assoc.example', Role: 'To', IsExternal: false }]),
        Subject: 'AV soundcheck moved to 2pm',
        BodyPlainText: 'Heads up, Ballroom B soundcheck moved to 2pm.',
        IsDraft: false,
        OutboxState: 'None',
        ReceivedAt: new Date('2026-12-28T14:00:00.000Z'),
      },
    ],
    'MJ: Inbox Governance Policies': [
      {
        ID: '10000000-0000-4000-8000-000000000099',
        Name: 'Org Default',
        ScopeLevel: 'Organization',
        Priority: 10,
        AllowExternalAutoSend: false,
        AllowInternalAutoSend: false,
        AllowAgentDrafting: overrides?.AllowAgentDrafting ?? true,
        RequireApprovalForExternal: true,
        MaxAutoSendsPerHour: 0,
        UndoWindowSeconds: 10,
        ConfigJSON: JSON.stringify({ InternalDomains: ['meridian-assoc.example'] }),
        IsActive: true,
      },
    ],
    'MJ: Tags': [{ ID: TAG_URGENT_ID, Name: 'Sponsor', DisplayName: 'Sponsor' }],
    'MJ: Tagged Items': [{ ID: '83000000-0000-4000-8000-000000000001', TagID: TAG_URGENT_ID, Tag: 'Sponsor', EntityID: ENTITY_THREADS_ID, RecordID: THR_EMAIL_ID }],
    'MJ: AI Agent Requests': [],
  };
}

describe('Governed Inbox Management Skill & Action Contracts', () => {
  const originalSecret = process.env[INBOX_HMAC_SECRET_ENV];

  beforeEach(() => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalSecret === undefined) delete process.env[INBOX_HMAC_SECRET_ENV];
    else process.env[INBOX_HMAC_SECRET_ENV] = originalSecret;
  });

  it('packages all 14 governed Inbox actions in Inbox Management skill, links Chief of Staff, and resolves every DriverClass', () => {
    const actionsMeta = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'metadata/actions/.inbox-actions.json'), 'utf8'),
    ) as Array<{ primaryKey: { ID: string }; fields: { Name: string; DriverClass: string; Status: string } }>;
    const skillMeta = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'metadata/ai-skills/.inbox-management-skill.json'), 'utf8'),
    ) as Array<{
      fields: { Name: string; Status: string; ActivationMode: string };
      relatedEntities: { 'MJ: AI Skill Actions': Array<{ fields: { ActionID: string; Role?: string } }> };
    }>;
    const linkMeta = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'metadata/ai-agent-skills/.chief-of-staff-inbox-management.json'), 'utf8'),
    ) as Array<{ fields: { AgentID: string; SkillID: string; Status: string } }>;
    const cosTemplate = fs.readFileSync(
      path.join(REPO_ROOT, 'metadata/prompts/templates/chief-of-staff/chief-of-staff.template.md'),
      'utf8',
    );
    const skillTemplate = fs.readFileSync(
      path.join(REPO_ROOT, 'metadata/ai-skills/templates/inbox-management.skill.md'),
      'utf8',
    );

    expect(actionsMeta).toHaveLength(14);
    expect(skillMeta[0].fields.Name).toBe('Inbox Management');
    expect(skillMeta[0].fields.Status).toBe('Active');
    expect(skillMeta[0].fields.ActivationMode).toBe('Auto');
    expect(linkMeta[0].fields.AgentID).toBe('@lookup:MJ: AI Agents.Name=Chief of Staff');
    expect(linkMeta[0].fields.SkillID).toBe('@lookup:MJ: AI Skills.Name=Inbox Management');
    expect(linkMeta[0].fields.Status).toBe('Active');

    const skillRefs = skillMeta[0].relatedEntities['MJ: AI Skill Actions'].map((r) => r.fields.ActionID);
    expect(skillRefs).toHaveLength(14);
    const briefingLink = skillMeta[0].relatedEntities['MJ: AI Skill Actions'].find((r) => r.fields.ActionID === '@lookup:MJ: Actions.Name=Get Agent Inbox Briefing');
    expect(briefingLink?.fields.Role).toBe('Briefing');
    const inboxBriefingSummaryLink = skillMeta[0].relatedEntities['MJ: AI Skill Actions'].find((r) => r.fields.ActionID === '@lookup:MJ: Actions.Name=Get Inbox Briefing Summary');
    expect(inboxBriefingSummaryLink?.fields.Role).toBe('Briefing');

    for (const action of actionsMeta) {
      expect(action.fields.Status).toBe('Active');
      const matchesByName = skillRefs.includes(`@lookup:MJ: Actions.Name=${action.fields.Name}`);
      const matchesById = skillRefs.includes(`@lookup:MJ: Actions.ID=${action.primaryKey.ID}`);
      expect(matchesByName || matchesById, `Missing '${action.fields.Name}' from Inbox Management skill`).toBe(true);

      const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, action.fields.DriverClass);
      expect(instance, `DriverClass '${action.fields.DriverClass}' failed to resolve`).toBeDefined();
      expect(skillTemplate).toContain(action.fields.Name);
    }

    // COS prompt explicitly prefers governed Inbox Management skill over direct OAuth
    expect(cosTemplate).toContain('Prefer the Governed `Inbox Management` Skill First');
    expect(cosTemplate).toContain('Search Inbox Messages');
    expect(cosTemplate).toContain('Draft Inbox Reply');
    expect(cosTemplate).toContain('Send Inbox Message');
  });

  it('SearchInboxMessagesAction forwards UnreadOnly/Priority/TagName, validates Limit, and enriches Email/Teams provenance', async () => {
    const provider = makeProvider(makeBaseTables());
    const user = makeUser();
    const params: RunActionParams = {
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID },
      Params: [
        { Name: 'UnreadOnly', Value: 'true', Type: 'Input' },
        { Name: 'Priority', Value: 'urgent', Type: 'Input' },
        { Name: 'TagName', Value: 'Sponsor', Type: 'Input' },
        { Name: 'Limit', Value: '', Type: 'Input' },
      ],
    } as unknown as RunActionParams;

    const res = await new SearchInboxMessagesAction().Run(params);
    expect(res.Success, res.Message).toBe(true);
    const rows = params.Params.find((p) => p.Name === 'ThreadsJSON')?.Value as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].ID).toBe(THR_EMAIL_ID);
    expect(rows[0].SourceChannelKind).toBe('Email');
    expect(rows[0].SenderName).toBe('Elena Alvarez');
    expect(rows[0].SenderAddress).toBe('elena@sponsor-corp.example');
    expect(rows[0].Tags).toEqual(['Sponsor']);
  });

  it('DraftInboxReplyAction persists a governed draft directly from BodyPlainText without nested LLM calls and blocks when AllowAgentDrafting=false', async () => {
    const aiSpy = vi.spyOn(InboxAIService.prototype, 'GenerateDraftReply');
    const tables = makeBaseTables({ AllowAgentDrafting: true });
    const provider = makeProvider(tables);
    const user = makeUser();

    const params: RunActionParams = {
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID },
      Params: [
        { Name: 'ThreadID', Value: THR_EMAIL_ID, Type: 'Input' },
        { Name: 'BodyPlainText', Value: 'Hi Elena, confirming your 10:00 AM keynote slot.', Type: 'Input' },
      ],
    } as unknown as RunActionParams;

    const okRes = await new DraftInboxReplyAction().Run(params);
    expect(okRes.Success, okRes.Message).toBe(true);
    expect(aiSpy).not.toHaveBeenCalled();
    const draftId = String(params.Params.find((p) => p.Name === 'DraftMessageID')?.Value ?? '');
    expect(draftId).toBeTruthy();
    const savedDraft = tables['MJ: Inbox Messages'].find((m) => m.ID === draftId);
    expect(savedDraft?.IsDraft).toBe(true);
    expect(savedDraft?.OutboxState).toBe('None');
    expect(savedDraft?.SentAt).toBeNull();
    expect(savedDraft?.AuthoredBy).toBe('Agent Draft Unedited');
    expect(savedDraft?.Subject).toBe('Re: Sponsor keynote confirmation needed');

    // Direct BodyPlainText draft to external audience must still populate external-audience cautions
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const directRes = await svc.DraftReply(provider, user, {
      ThreadID: THR_EMAIL_ID,
      BodyPlainText: 'Direct reply to external sponsor.',
      PersistDraft: false,
      TrustedAgentID: AGENT_ID,
    });
    expect(directRes.Success).toBe(true);
    expect((directRes.Cautions ?? []).some((c) => /external/i.test(c))).toBe(true);

    // Now verify AllowAgentDrafting=false still blocks direct BodyPlainText drafts!
    const blockedProvider = makeProvider(makeBaseTables({ AllowAgentDrafting: false }));
    const blockedRes = await new DraftInboxReplyAction().Run({
      ContextUser: user,
      Provider: blockedProvider,
      Context: { AgentID: AGENT_ID },
      Params: [
        { Name: 'ThreadID', Value: THR_EMAIL_ID, Type: 'Input' },
        { Name: 'BodyPlainText', Value: 'Blocked draft body', Type: 'Input' },
      ],
    } as unknown as RunActionParams);
    expect(blockedRes.Success).toBe(false);
    expect(blockedRes.ResultCode).toBe('DRAFT_BLOCKED');
  });

  it('SendInboxMessageAction resolves unambiguous Email account when AccountID is omitted and routes external send to PENDING_APPROVAL', async () => {
    const tables = makeBaseTables();
    const provider = makeProvider(tables);
    const user = makeUser();

    const params: RunActionParams = {
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID, AgentRunID: AGENT_RUN_ID },
      Params: [
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'vendor@external.invalid', IsExternal: true }]), Type: 'Input' },
        { Name: 'Subject', Value: 'External vendor request', Type: 'Input' },
        { Name: 'BodyPlainText', Value: 'Please send updated quote.', Type: 'Input' },
      ],
    } as unknown as RunActionParams;

    const res = await new SendInboxMessageAction().Run(params);
    expect(res.Success, res.Message).toBe(true);
    expect(res.ResultCode).toBe('PENDING_APPROVAL');
    expect(params.Params.find((p) => p.Name === 'Outcome')?.Value).toBe('Pending Approval');
    expect(tables['MJ: AI Agent Requests']).toHaveLength(1);
    const createdMsg = tables['MJ: Inbox Messages'].find(
      (m) => m.ID === params.Params.find((p) => p.Name === 'MessageID')?.Value,
    );
    expect(createdMsg?.AccountID).toBe(ACCT_EMAIL_ID);
    expect(createdMsg?.OutboxState).toBe('Pending Approval');
    expect(createdMsg?.SentAt).toBeNull();

    // When a user has ONLY a Teams account (zero Mail-shaped accounts), preferEmail=true must
    // return 'none' instead of silently routing an email compose over Teams.
    const teamsOnlyTables = makeBaseTables();
    teamsOnlyTables['MJ: Inbox Accounts'] = teamsOnlyTables['MJ: Inbox Accounts'].filter(
      (a) => a.ID === ACCT_TEAMS_ID,
    );
    const teamsOnlySvc = new InboxService({ HmacSecret: TEST_SECRET });
    const teamsOnlyRes = await teamsOnlySvc.ResolveDefaultSendAccount(
      makeProvider(teamsOnlyTables),
      user,
      AGENT_ID,
      true,
    );
    expect(teamsOnlyRes.Status).toBe('none');
  });

  it('CategorizeAndTagInboxThreadAction normalizes lowercase Priority and parses JSON-string & comma-separated Tags', async () => {
    const tables = makeBaseTables();
    const provider = makeProvider(tables);
    const user = makeUser();

    const res1 = await new CategorizeAndTagInboxThreadAction().Run({
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID },
      Params: [
        { Name: 'ThreadID', Value: THR_TEAMS_ID, Type: 'Input' },
        { Name: 'Priority', Value: 'urgent', Type: 'Input' },
        { Name: 'Tags', Value: '["Urgent", "AV-Ops"]', Type: 'Input' },
      ],
    } as unknown as RunActionParams);
    expect(res1.Success, res1.Message).toBe(true);
    const teamsThread = tables['MJ: Inbox Threads'].find((t) => t.ID === THR_TEAMS_ID)!;
    expect(teamsThread.TriagePriority).toBe('Urgent');
    const createdTagNames = tables['MJ: Tags'].map((t) => String(t.Name));
    expect(createdTagNames).toContain('Urgent');
    expect(createdTagNames).toContain('AV-Ops');

    const res2 = await new CategorizeAndTagInboxThreadAction().Run({
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID },
      Params: [
        { Name: 'ThreadID', Value: THR_TEAMS_ID, Type: 'Input' },
        { Name: 'Tags', Value: 'Executive, FollowUp', Type: 'Input' },
      ],
    } as unknown as RunActionParams);
    expect(res2.Success, res2.Message).toBe(true);
    const updatedTagNames = tables['MJ: Tags'].map((t) => String(t.Name));
    expect(updatedTagNames).toContain('Executive');
    expect(updatedTagNames).toContain('FollowUp');
  });

  it('fails closed immediately if INBOX_HMAC_SECRET is unset after an earlier action call', async () => {
    const provider = makeProvider(makeBaseTables());
    const user = makeUser();
    const okRes = await new SearchInboxMessagesAction().Run({
      ContextUser: user,
      Provider: provider,
      Params: [],
    } as unknown as RunActionParams);
    expect(okRes.Success).toBe(true);

    delete process.env[INBOX_HMAC_SECRET_ENV];
    await expect(
      new SearchInboxMessagesAction().Run({
        ContextUser: user,
        Provider: provider,
        Params: [],
      } as unknown as RunActionParams),
    ).rejects.toThrow(/INBOX_HMAC_SECRET/);
  });

  it('exposes ApplyInboxTriagePlanAction and RollbackInboxTriagePlanAction as registered BaseAction classes', () => {
    expect(ApplyInboxTriagePlanAction).toBeDefined();
    expect(RollbackInboxTriagePlanAction).toBeDefined();
  });

  it('enforces server-side EmailChannelMode=DraftOnly and Disabled on SendInboxMessageAction even when AllowInternalAutoSend=true', async () => {
    AgentUserPolicyEngine.Instance.ClearCache();
    const tables = makeBaseTables();
    // Org policy explicitly permits internal auto-send with 0 undo delay
    tables['MJ: Inbox Governance Policies'][0].AllowInternalAutoSend = true;
    tables['MJ: Inbox Governance Policies'][0].MaxAutoSendsPerHour = 20;
    tables['MJ: Inbox Governance Policies'][0].UndoWindowSeconds = 0;

    const baseProvider = makeProvider(tables);
    const entitiesWithPolicies = [
      ...(baseProvider.Entities as unknown as Array<Record<string, unknown>>),
      { ID: '81000000-0000-4000-8000-000000000090', Name: 'MJ: AI Agent User Policies', FirstPrimaryKey: { Name: 'ID' }, Fields: [{ Name: 'ID' }] },
    ];
    const provider = {
      ...baseProvider,
      Entities: entitiesWithPolicies,
      EntityByName: (name: string) =>
        entitiesWithPolicies.find((e) => String(e.Name).toLowerCase() === name.trim().toLowerCase()),
    } as unknown as IMetadataProvider;
    const user = makeUser();

    // 1. DraftOnly ceiling blocks internal auto-send and routes to PENDING_APPROVAL
    const resolveSpy = vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValue({
      status: 'found',
      policy: {
        ID: 'pol-draft-only',
        AgentID: AGENT_ID,
        UserID: USER_ID,
        Status: 'Active',
        EmailChannelMode: 'DraftOnly',
        RequireApprovalForExternalComms: true,
      } as never,
    });
    const draftOnlyParams: RunActionParams = {
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID, AgentRunID: AGENT_RUN_ID },
      Params: [
        { Name: 'AccountID', Value: ACCT_EMAIL_ID, Type: 'Input' },
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'peer@meridian-assoc.example', IsExternal: false }]), Type: 'Input' },
        { Name: 'Subject', Value: 'Internal sync', Type: 'Input' },
        { Name: 'BodyPlainText', Value: 'Internal update.', Type: 'Input' },
      ],
    } as unknown as RunActionParams;
    const draftOnlyRes = await new SendInboxMessageAction().Run(draftOnlyParams);
    expect(draftOnlyRes.Success, draftOnlyRes.Message).toBe(true);
    expect(draftOnlyRes.ResultCode).toBe('PENDING_APPROVAL');
    expect(tables['MJ: AI Agent Requests']).toHaveLength(1);

    // 2. Disabled ceiling refuses send outright with CHANNEL_POLICY_BLOCKED
    resolveSpy.mockResolvedValue({
      status: 'found',
      policy: {
        ID: 'pol-disabled',
        AgentID: AGENT_ID,
        UserID: USER_ID,
        Status: 'Active',
        EmailChannelMode: 'Disabled',
        RequireApprovalForExternalComms: true,
      } as never,
    });
    const disabledRes = await new SendInboxMessageAction().Run({
      ContextUser: user,
      Provider: provider,
      Context: { AgentID: AGENT_ID, AgentRunID: AGENT_RUN_ID },
      Params: [
        { Name: 'AccountID', Value: ACCT_EMAIL_ID, Type: 'Input' },
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'peer@meridian-assoc.example', IsExternal: false }]), Type: 'Input' },
        { Name: 'Subject', Value: 'Blocked send', Type: 'Input' },
        { Name: 'BodyPlainText', Value: 'Should be blocked.', Type: 'Input' },
      ],
    } as unknown as RunActionParams);
    expect(disabledRes.Success).toBe(false);
    expect(disabledRes.ResultCode).toBe('CHANNEL_POLICY_BLOCKED');
    AgentUserPolicyEngine.Instance.ClearCache();
  });
});
