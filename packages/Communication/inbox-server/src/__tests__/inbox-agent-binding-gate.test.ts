import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import {
  CompositeKey,
  EntityPermissionType,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
  ApplyInboxTriagePlanAction,
  AttachInboxMessageToRecordAction,
  BaseInboxChannelProvider,
  CategorizeAndTagInboxThreadAction,
  DraftInboxReplyAction,
  ExecuteInboxProviderActionAction,
  ExplainInboxThreadTriageAction,
  GetInboxThreadAction,
  INBOX_HMAC_SECRET_ENV,
  InboxAIService,
  InboxService,
  LoadInboxServer,
  ResolveAgentAccessibleInboxAccounts,
  RollbackInboxTriagePlanAction,
  SearchInboxMessagesAction,
  SendInboxMessageAction,
  SimulateInboxTriagePlanAction,
  SnoozeOrArchiveInboxThreadAction,
  type InboxChannelProviderContext,
  type InboxExecuteProviderActionInput,
  type InboxExecuteProviderActionResult,
  type ProviderActionDescriptor,
} from '../index.js';

LoadInboxServer();

const TEST_SECRET = 'agent-binding-gate-test-hmac-secret-32chars';

const USER_ALICE_ID = '31000000-0000-4000-8000-000000000001';
const USER_BOB_ID = '31000000-0000-4000-8000-000000000002';
const ROLE_USER_ID = '21000000-0000-4000-8000-000000000001';

const AGENT_PEPPER_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_SAGE_ID = '91000000-0000-4000-8000-000000000002';
const AGENT_PARTIAL_ID = '91000000-0000-4000-8000-000000000003';
const AGENT_RUN_ID = '92000000-0000-4000-8000-000000000001';

const ENTITY_AI_AGENTS_ID = '62000000-0000-4000-8000-000000000010';
const ENTITY_APPLICATIONS_ID = '62000000-0000-4000-8000-000000000011';
const ENTITY_THREADS_ID = '62000000-0000-4000-8000-000000000001';
const ENTITY_MESSAGES_ID = '62000000-0000-4000-8000-000000000002';
const ENTITY_LINKS_ID = '62000000-0000-4000-8000-000000000003';
const ENTITY_ACCOUNTS_ID = '62000000-0000-4000-8000-000000000004';
const ENTITY_CUSTOMERS_ID = '62000000-0000-4000-8000-000000000020';

const CH_OUTLOOK_ID = '41000000-0000-4000-8000-000000000001';
const CH_TEAMS_ID = '41000000-0000-4000-8000-000000000002';
const CH_GMAIL_ID = '41000000-0000-4000-8000-000000000003';
const CH_COLLAB_ID = '41000000-0000-4000-8000-000000000004';

const TYPE_M365_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const TYPE_GOOGLE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';

const UCA_M365_ID = '52000000-0000-4000-8000-000000000001';
const UCA_GMAIL_ID = '52000000-0000-4000-8000-000000000002';
const UCA_BOB_M365_ID = '52000000-0000-4000-8000-000000000003';

const ACCT_OUTLOOK_ID = '51000000-0000-4000-8000-000000000001';
const ACCT_TEAMS_ID = '51000000-0000-4000-8000-000000000002';
const ACCT_GMAIL_ID = '51000000-0000-4000-8000-000000000003';
const ACCT_COLLAB_ID = '51000000-0000-4000-8000-000000000004';
const ACCT_BOB_OUTLOOK_ID = '51000000-0000-4000-8000-000000000005';

const THR_OUTLOOK_ID = '71000000-0000-4000-8000-000000000001';
const THR_TEAMS_ID = '71000000-0000-4000-8000-000000000002';
const THR_GMAIL_ID = '71000000-0000-4000-8000-000000000003';
const THR_COLLAB_ID = '71000000-0000-4000-8000-000000000004';
const THR_BOB_OUTLOOK_ID = '71000000-0000-4000-8000-000000000005';

const MSG_OUTLOOK_ID = '72000000-0000-4000-8000-000000000001';
const MSG_TEAMS_ID = '72000000-0000-4000-8000-000000000002';
const MSG_GMAIL_ID = '72000000-0000-4000-8000-000000000003';
const MSG_COLLAB_ID = '72000000-0000-4000-8000-000000000004';
const MSG_BOB_OUTLOOK_ID = '72000000-0000-4000-8000-000000000005';

const BINDING_PEPPER_M365_ID = '81000000-0000-4000-8000-000000000001';
const BINDING_SAGE_PAUSED_ID = '81000000-0000-4000-8000-000000000002';
const BINDING_PARTIAL_M365_ID = '81000000-0000-4000-8000-000000000003';

function makeUser(
  id: string = USER_ALICE_ID,
  options?: { Email?: string; Name?: string; Type?: string },
): UserInfo {
  const user: Record<string, unknown> = {
    ID: id,
    Name: options?.Name ?? 'Alice Executive',
    Email: options?.Email ?? 'alice@example.org',
    Type: options?.Type ?? 'User',
    IsActive: true,
    UserRoles: [{ RoleID: ROLE_USER_ID, Role: 'UI' }],
  };
  Object.defineProperty(user, 'IsOwner', {
    get: () => String(user.Type ?? '').trim().toLowerCase() === 'owner',
    enumerable: true,
  });
  return user as unknown as UserInfo;
}

interface FakeRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  Load?: (id: string) => Promise<boolean>;
  GetAll?: () => Record<string, unknown>;
  PrimaryKey?: CompositeKey;
}

interface HarnessOptions {
  Bindings?: FakeRow[];
  Accounts?: FakeRow[];
  Threads?: FakeRow[];
  Messages?: FakeRow[];
  FailBindingsLookup?: boolean;
}

interface BindingTestHarness {
  Provider: IMetadataProvider;
  Tables: Record<string, FakeRow[]>;
  BindingQuerySpy: ReturnType<typeof vi.fn>;
  SaveSpy: ReturnType<typeof vi.fn>;
}

function defaultSeedAccounts(): FakeRow[] {
  return [
    {
      ID: ACCT_OUTLOOK_ID,
      ChannelTypeID: CH_OUTLOOK_ID,
      OwnerUserID: USER_ALICE_ID,
      UserConnectedAccountID: UCA_M365_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice Work Outlook',
      AddressOrHandle: 'alice@example.org',
      IsActive: true,
    },
    {
      ID: ACCT_TEAMS_ID,
      ChannelTypeID: CH_TEAMS_ID,
      OwnerUserID: USER_ALICE_ID,
      UserConnectedAccountID: UCA_M365_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice Work — Teams',
      AddressOrHandle: 'alice@example.org',
      IsActive: true,
    },
    {
      ID: ACCT_GMAIL_ID,
      ChannelTypeID: CH_GMAIL_ID,
      OwnerUserID: USER_ALICE_ID,
      UserConnectedAccountID: UCA_GMAIL_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice Gmail',
      AddressOrHandle: 'alice@gmail.com',
      IsActive: true,
    },
    {
      ID: ACCT_COLLAB_ID,
      ChannelTypeID: CH_COLLAB_ID,
      OwnerUserID: USER_ALICE_ID,
      UserConnectedAccountID: null,
      AccountScope: 'Native Virtual',
      DisplayLabel: 'MJ Collaboration',
      AddressOrHandle: 'alice@example.org',
      IsActive: true,
    },
    {
      ID: ACCT_BOB_OUTLOOK_ID,
      ChannelTypeID: CH_OUTLOOK_ID,
      OwnerUserID: USER_BOB_ID,
      UserConnectedAccountID: UCA_BOB_M365_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Bob Secret Outlook',
      AddressOrHandle: 'bob@example.org',
      IsActive: true,
    },
  ];
}

function defaultSeedThreads(): FakeRow[] {
  return [
    {
      ID: THR_OUTLOOK_ID,
      AccountID: ACCT_OUTLOOK_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: 'outlook-conv-1',
      Subject: 'Q4 Board Deck Confidential',
      Snippet: 'Top secret revenue numbers for Q4.',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: new Date('2026-12-26T15:00:00Z'),
      MessageCount: 1,
    },
    {
      ID: THR_TEAMS_ID,
      AccountID: ACCT_TEAMS_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: 'teams-chat-1',
      Subject: 'Teams 1:1 with CFO',
      Snippet: 'Confidential compensation review in Teams.',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: new Date('2026-12-26T14:00:00Z'),
      MessageCount: 1,
    },
    {
      ID: THR_GMAIL_ID,
      AccountID: ACCT_GMAIL_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: 'gmail-thr-1',
      Subject: 'Personal Gmail Banking Alert',
      Snippet: 'Confidential account B statement ready.',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: true,
      LastMessageAt: new Date('2026-12-26T13:00:00Z'),
      MessageCount: 1,
    },
    {
      ID: THR_COLLAB_ID,
      AccountID: ACCT_COLLAB_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: 'c011ab00-0000-4000-8000-000000000001',
      Subject: 'Internal MJ Collaboration Note',
      Snippet: 'Native collaboration thread without external OAuth.',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: new Date('2026-12-26T12:00:00Z'),
      MessageCount: 1,
    },
    {
      ID: THR_BOB_OUTLOOK_ID,
      AccountID: ACCT_BOB_OUTLOOK_ID,
      OwnerUserID: USER_BOB_ID,
      ProviderThreadID: 'bob-outlook-1',
      Subject: 'Bob Private Thread',
      Snippet: 'Bob private data.',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: new Date('2026-12-26T11:00:00Z'),
      MessageCount: 1,
    },
  ];
}

function defaultSeedMessages(): FakeRow[] {
  return [
    {
      ID: MSG_OUTLOOK_ID,
      ThreadID: THR_OUTLOOK_ID,
      AccountID: ACCT_OUTLOOK_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'outlook-msg-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Email',
      SenderName: 'Board Chair',
      SenderAddress: 'chair@example.org',
      Subject: 'Q4 Board Deck Confidential',
      BodyPlainText: 'Confidential board deck numbers.',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      IsDraft: false,
      OutboxState: 'None',
      SentAt: new Date('2026-12-26T15:00:00Z'),
      ReceivedAt: new Date('2026-12-26T15:00:00Z'),
      MetadataJSON: null,
    },
    {
      ID: MSG_TEAMS_ID,
      ThreadID: THR_TEAMS_ID,
      AccountID: ACCT_TEAMS_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'teams-msg-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Teams',
      SenderName: 'CFO',
      SenderAddress: 'cfo@example.org',
      Subject: 'Teams 1:1 with CFO',
      BodyPlainText: 'Confidential compensation review in Teams.',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      IsDraft: false,
      OutboxState: 'None',
      SentAt: new Date('2026-12-26T14:00:00Z'),
      ReceivedAt: new Date('2026-12-26T14:00:00Z'),
      MetadataJSON: null,
    },
    {
      ID: MSG_GMAIL_ID,
      ThreadID: THR_GMAIL_ID,
      AccountID: ACCT_GMAIL_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'gmail-msg-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Email',
      SenderName: 'Bank',
      SenderAddress: 'alerts@bank.example',
      Subject: 'Personal Gmail Banking Alert',
      BodyPlainText: 'Confidential account B statement ready.',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice', Address: 'alice@gmail.com', Role: 'To', IsExternal: true }]),
      IsDraft: false,
      OutboxState: 'None',
      SentAt: new Date('2026-12-26T13:00:00Z'),
      ReceivedAt: new Date('2026-12-26T13:00:00Z'),
      MetadataJSON: null,
    },
    {
      ID: MSG_COLLAB_ID,
      ThreadID: THR_COLLAB_ID,
      AccountID: ACCT_COLLAB_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'collab-msg-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Teammate',
      SenderAddress: 'team@example.org',
      Subject: 'Internal MJ Collaboration Note',
      BodyPlainText: 'Native collaboration thread without external OAuth.',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      IsDraft: false,
      OutboxState: 'None',
      SentAt: new Date('2026-12-26T12:00:00Z'),
      ReceivedAt: new Date('2026-12-26T12:00:00Z'),
      MetadataJSON: null,
    },
    {
      ID: MSG_BOB_OUTLOOK_ID,
      ThreadID: THR_BOB_OUTLOOK_ID,
      AccountID: ACCT_BOB_OUTLOOK_ID,
      OwnerUserID: USER_BOB_ID,
      ProviderMessageID: 'bob-msg-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Email',
      SenderName: 'Bob Sender',
      SenderAddress: 'sender@example.org',
      Subject: 'Bob Private Thread',
      BodyPlainText: 'Bob private message body.',
      RecipientsJSON: JSON.stringify([{ Name: 'Bob', Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
      IsDraft: false,
      OutboxState: 'None',
      SentAt: new Date('2026-12-26T11:00:00Z'),
      ReceivedAt: new Date('2026-12-26T11:00:00Z'),
      MetadataJSON: null,
    },
  ];
}

function createBindingTestHarness(options: HarnessOptions = {}): BindingTestHarness {
  const tables: Record<string, FakeRow[]> = {
    'MJ: Inbox Governance Policies': [
      {
        ID: '11000000-0000-4000-8000-000000000001',
        Name: 'Org Default',
        ScopeLevel: 'Organization',
        Priority: 10,
        AllowExternalAutoSend: false,
        AllowInternalAutoSend: false,
        AllowAgentDrafting: true,
        RequireApprovalForExternal: true,
        MaxAutoSendsPerHour: 5,
        UndoWindowSeconds: 0,
        ReadDwellMs: 1500,
        BusyChatCollapseThreshold: 5,
        BodyRetentionDays: 90,
        AllowedChannelTypeIDsJSON: null,
        EnableAITriage: true,
        ConfigJSON: JSON.stringify({ InternalDomains: ['example.org'] }),
        IsActive: true,
      },
    ],
    'MJ: Inbox Channel Types': [
      { ID: CH_OUTLOOK_ID, Name: 'Outlook', DisplayName: 'Outlook Mail', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      { ID: CH_TEAMS_ID, Name: 'Teams', DisplayName: 'Microsoft Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      { ID: CH_GMAIL_ID, Name: 'Gmail', DisplayName: 'Google Gmail', DriverClass: 'GmailOAuth', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DisplayName: 'MJ Collaboration', DriverClass: 'MJCollaboration', IsActive: true },
    ],
    'MJ: User Connected Account Types': [
      { ID: TYPE_M365_ID, Name: 'Microsoft 365', Code: 'microsoft365', Status: 'Active', IsEnabledForOrg: true },
      { ID: TYPE_GOOGLE_ID, Name: 'Google', Code: 'google', Status: 'Active', IsEnabledForOrg: true },
    ],
    'MJ: User Connected Accounts': [
      { ID: UCA_M365_ID, UserID: USER_ALICE_ID, TypeID: TYPE_M365_ID, Label: 'Alice Work M365', DisplayName: 'Alice Work M365', ExternalEmail: 'alice@example.org', Status: 'Connected' },
      { ID: UCA_GMAIL_ID, UserID: USER_ALICE_ID, TypeID: TYPE_GOOGLE_ID, Label: 'Alice Personal Gmail', DisplayName: 'Alice Personal Gmail', ExternalEmail: 'alice@gmail.com', Status: 'Connected' },
      { ID: UCA_BOB_M365_ID, UserID: USER_BOB_ID, TypeID: TYPE_M365_ID, Label: 'Bob Work M365', DisplayName: 'Bob Work M365', ExternalEmail: 'bob@example.org', Status: 'Connected' },
    ],
    'MJ: User Connected Account Bindings': options.Bindings ?? [],
    'MJ: Conversations': [
      { ID: 'c011ab00-0000-4000-8000-000000000001', UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: null, Name: 'Internal MJ Collaboration Note', IsArchived: false },
    ],
    'MJ: Inbox Accounts': options.Accounts ?? defaultSeedAccounts(),
    'MJ: Inbox Threads': options.Threads ?? defaultSeedThreads(),
    'MJ: Inbox Messages': options.Messages ?? defaultSeedMessages(),
    'MJ: Inbox Rules': [],
    'MJ: Inbox Categories': [],
    'MJ: Inbox Entity Links': [],
    'MJ: Inbox Entity Resolvers': [],
    'MJ: User Settings': [],
    'MJ: Tags': [],
    'MJ: Tagged Items': [],
  };

  const bindingQuerySpy = vi.fn();
  const saveSpy = vi.fn();
  let seq = 1;

  const entityDefs: Record<string, { ID: string; Name: string; FirstPrimaryKey: { Name: string } }> = {
    'MJ: AI Agents': { ID: ENTITY_AI_AGENTS_ID, Name: 'MJ: AI Agents', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: Applications': { ID: ENTITY_APPLICATIONS_ID, Name: 'MJ: Applications', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: Inbox Threads': { ID: ENTITY_THREADS_ID, Name: 'MJ: Inbox Threads', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: Inbox Messages': { ID: ENTITY_MESSAGES_ID, Name: 'MJ: Inbox Messages', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: Inbox Entity Links': { ID: ENTITY_LINKS_ID, Name: 'MJ: Inbox Entity Links', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: Inbox Accounts': { ID: ENTITY_ACCOUNTS_ID, Name: 'MJ: Inbox Accounts', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: User Connected Account Bindings': { ID: '62000000-0000-4000-8000-000000000012', Name: 'MJ: User Connected Account Bindings', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: User Connected Accounts': { ID: '62000000-0000-4000-8000-000000000013', Name: 'MJ: User Connected Accounts', FirstPrimaryKey: { Name: 'ID' } },
    'MJ: User Connected Account Types': { ID: '62000000-0000-4000-8000-000000000014', Name: 'MJ: User Connected Account Types', FirstPrimaryKey: { Name: 'ID' } },
    'Customers': { ID: ENTITY_CUSTOMERS_ID, Name: 'Customers', FirstPrimaryKey: { Name: 'ID' } },
  };

  const attachEntityMethods = (entityName: string, row: FakeRow): FakeRow => {
    if (!row.PrimaryKey) {
      row.PrimaryKey = new CompositeKey([{ FieldName: 'ID', Value: row.ID }]);
    }
    row.GetAll = () => {
      const plain: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (typeof v !== 'function' && k !== 'PrimaryKey' && k !== 'Fields') {
          plain[k] = v;
        }
      }
      return plain;
    };
    row['CheckPermissions'] = () => true;
    row['SetMany'] = (vals: Record<string, unknown>) => Object.assign(row, vals);
    row['Fields'] = [];
    row.Save = async () => {
      saveSpy(entityName, row.ID, row.GetAll!());
      const list = tables[entityName] ?? (tables[entityName] = []);
      const idx = list.findIndex((r) => UUIDsEqual(r.ID, row.ID));
      if (idx >= 0) list[idx] = row;
      else list.push(row);
      return true;
    };
    row.Delete = async () => {
      const list = tables[entityName] ?? [];
      const idx = list.findIndex((r) => UUIDsEqual(r.ID, row.ID));
      if (idx >= 0) list.splice(idx, 1);
      return true;
    };
    row.Load = async (id: string) => {
      const found = (tables[entityName] ?? []).find((r) => UUIDsEqual(r.ID, id));
      if (!found) return false;
      Object.assign(row, found);
      return true;
    };
    return row;
  };

  for (const [entityName, rows] of Object.entries(tables)) {
    for (const r of rows) {
      attachEntityMethods(entityName, r);
    }
  }

  const stripMatchedOuterParens = (raw: string): string => {
    let s = raw.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      let depth = 0;
      let wrapsAll = true;
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
      if (!wrapsAll) break;
      s = s.slice(1, -1).trim();
    }
    return s;
  };

  const evalSingleClause = (row: FakeRow, rawClause: string): boolean => {
    const clause = stripMatchedOuterParens(rawClause);
    if (!clause) return true;

    const isActiveMatch = /^IsActive\s*=\s*([01])$/i.exec(clause);
    if (isActiveMatch) {
      return Boolean(row['IsActive'] ?? true) === (isActiveMatch[1] === '1');
    }
    const eqMatch = /^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i.exec(clause);
    if (eqMatch) {
      const actual = row[eqMatch[1]!];
      return actual != null && String(actual).toLowerCase() === eqMatch[2]!.toLowerCase();
    }
    const inMatch = /^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i.exec(clause);
    if (inMatch) {
      const vals = [...inMatch[2]!.matchAll(/'([^']*)'/g)].map((m) => m[1]!.toLowerCase());
      return vals.includes(String(row[inMatch[1]!] ?? '').toLowerCase());
    }
    const notInMatch = /^([A-Za-z0-9_]+)\s+NOT\s+IN\s*\(([^)]+)\)$/i.exec(clause);
    if (notInMatch) {
      const vals = [...notInMatch[2]!.matchAll(/'([^']*)'/g)].map((m) => m[1]!.toLowerCase());
      return !vals.includes(String(row[notInMatch[1]!] ?? '').toLowerCase());
    }
    const likeMatch = /^([A-Za-z0-9_]+)\s+LIKE\s+'%([^%]*)%'/i.exec(clause);
    if (likeMatch) {
      const actual = String(row[likeMatch[1]!] ?? '').toLowerCase();
      return actual.includes(likeMatch[2]!.toLowerCase());
    }
    return true;
  };

  const splitTopLevel = (expr: string, keyword: 'AND' | 'OR'): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let inQuote = false;
    let start = 0;
    const upper = expr.toUpperCase();
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === "'") {
        inQuote = !inQuote;
        continue;
      }
      if (inQuote) continue;
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        const needle = ` ${keyword} `;
        if (upper.slice(i, i + needle.length) === needle) {
          parts.push(expr.slice(start, i).trim());
          start = i + needle.length;
          i += needle.length - 1;
        }
      }
    }
    parts.push(expr.slice(start).trim());
    return parts.filter(Boolean);
  };

  const evalBooleanExpr = (row: FakeRow, rawExpr: string): boolean => {
    const expr = stripMatchedOuterParens(rawExpr);
    if (!expr) return true;
    const orParts = splitTopLevel(expr, 'OR');
    if (orParts.length > 1) {
      return orParts.some((p) => evalBooleanExpr(row, p));
    }
    const andParts = splitTopLevel(expr, 'AND');
    if (andParts.length > 1) {
      return andParts.every((p) => evalBooleanExpr(row, p));
    }
    return evalSingleClause(row, expr);
  };

  const matchesFilter = (row: FakeRow, filter: string | undefined, user: UserInfo | undefined, entityName: string): boolean => {
    const isOwner = Boolean(user && (user as unknown as { IsOwner?: boolean }).IsOwner);
    if (!isOwner && user?.ID) {
      if (
        (entityName === 'MJ: Inbox Threads' ||
          entityName === 'MJ: Inbox Messages' ||
          entityName === 'MJ: Inbox Accounts') &&
        row['AccountScope'] !== 'Org Shared' &&
        typeof row['OwnerUserID'] === 'string' &&
        !UUIDsEqual(String(row['OwnerUserID']), user.ID)
      ) {
        return false;
      }
      if (
        (entityName === 'MJ: User Connected Account Bindings' ||
          entityName === 'MJ: User Connected Accounts') &&
        typeof row['UserID'] === 'string' &&
        !UUIDsEqual(String(row['UserID']), user.ID)
      ) {
        return false;
      }
    }

    if (!filter || !filter.trim()) return true;
    return evalBooleanExpr(row, filter);
  };

  const runViewImpl = async (
    params: { EntityName: string; ExtraFilter?: string; MaxRows?: number },
    user?: UserInfo,
  ) => {
    if (params.EntityName === 'MJ: User Connected Account Bindings') {
      bindingQuerySpy(params, user?.ID);
      if (options.FailBindingsLookup) {
        return { Success: false, Results: [], TotalRowCount: 0, ErrorMessage: 'Simulated DB lookup failure' };
      }
    }
    const rows = (tables[params.EntityName] ?? []).filter((r) =>
      matchesFilter(r, params.ExtraFilter, user, params.EntityName),
    );
    const sliced = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? rows.slice(0, params.MaxRows) : rows;
    return { Success: true, Results: sliced, TotalRowCount: rows.length };
  };

  const provider = {
    Entities: Object.values(entityDefs).map((d) => ({
      ...d,
      Fields: [],
      GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
      CheckPermissions: (_t: EntityPermissionType) => true,
    })),
    EntityByName: (name: string) => {
      const base = entityDefs[name] ?? { ID: `ent-${name}`, Name: name, FirstPrimaryKey: { Name: 'ID' } };
      return {
        ...base,
        FieldLevelSecurityApplies: false,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        Fields: [],
        GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
        CheckPermissions: (_t: EntityPermissionType) => true,
      };
    },
    RunView: runViewImpl,
    RunViews: async (paramsList: Array<{ EntityName: string; ExtraFilter?: string; MaxRows?: number }>, user?: UserInfo) =>
      Promise.all(paramsList.map((p) => runViewImpl(p, user))),
    GetEntityObject: async (entityName: string) => {
      const row = attachEntityMethods(entityName, { ID: `new-${seq++}` });
      return row;
    },
  } as unknown as IMetadataProvider;

  return { Provider: provider, Tables: tables, BindingQuerySpy: bindingQuerySpy, SaveSpy: saveSpy };
}

function buildActionParams(
  provider: IMetadataProvider,
  user: UserInfo,
  inputParams: Record<string, unknown>,
  agentId: string | null,
): RunActionParams {
  const paramsList: ActionParam[] = Object.entries(inputParams).map(([Name, Value]) => ({
    Name,
    Type: 'Input',
    Value,
  }));
  return {
    Provider: provider,
    ContextUser: user,
    Params: paramsList,
    Context: agentId ? { AgentID: agentId, AgentRunID: AGENT_RUN_ID } : undefined,
  } as unknown as RunActionParams;
}

function readOutputParam<T>(params: RunActionParams, name: string): T | undefined {
  const found = params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase());
  return found?.Value as T | undefined;
}

class StubProviderActionDriver extends BaseInboxChannelProvider {
  public readonly DriverClass = 'OutlookGraph';
  public readonly ExecuteSpy = vi.fn(async () => ({ Success: true, PropagatedToSource: true }));
  public readonly Capabilities = {
    Shape: 'Mail' as const,
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional' as const,
    CachePolicy: 'EncryptedBodyCache' as const,
    ExternalAudienceAware: true,
  };
  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return [
      {
        ActionKey: 'outlook.setFlag',
        DisplayName: 'Flag for Follow-Up',
        Description: 'Flag message in Outlook',
        SemanticAlias: 'FlagForFollowUp',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
    ];
  }
  public override async ExecuteProviderAction(
    _ctx: InboxChannelProviderContext,
    _input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    return this.ExecuteSpy();
  }
  public async SyncAccount(): Promise<{ SyncedThreadCount: number; SyncedMessageCount: number; NextCursor: string | null }> {
    return { SyncedThreadCount: 0, SyncedMessageCount: 0, NextCursor: null };
  }
  public async DispatchMessage(): Promise<{ ProviderMessageID: string; ProviderThreadID?: string }> {
    return { ProviderMessageID: 'sent-1' };
  }
}

describe('2-Layer Agent Inbox Binding Gate', () => {
  const prevSecret = process.env[INBOX_HMAC_SECRET_ENV];

  beforeEach(() => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
  });

  afterEach(() => {
    if (prevSecret === undefined) {
      delete process.env[INBOX_HMAC_SECRET_ENV];
    } else {
      process.env[INBOX_HMAC_SECRET_ENV] = prevSecret;
    }
  });

  it('allows human callers (TrustedAgentID === null) to see all accounts (Outlook, Teams, Gmail, Collaboration) with zero binding queries', async () => {
    const harness = createBindingTestHarness({ Bindings: [] });
    const alice = makeUser(USER_ALICE_ID);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    const resolved = await ResolveAgentAccessibleInboxAccounts(harness.Provider, alice, null);
    expect(resolved.AgentID).toBeNull();
    expect(resolved.FailClosedAllConnectedUnbound).toBe(false);
    expect(resolved.BindingDenial).toBeNull();
    expect(resolved.AccessibleAccounts.map((a) => a.ID)).toEqual(
      expect.arrayContaining([ACCT_OUTLOOK_ID, ACCT_TEAMS_ID, ACCT_GMAIL_ID, ACCT_COLLAB_ID]),
    );
    expect(harness.BindingQuerySpy).not.toHaveBeenCalled();

    const searchRes = await svc.Search(harness.Provider, alice, { Query: 'Confidential', Limit: 25 });
    expect(searchRes.ErrorCode).toBeUndefined();
    expect(searchRes.Threads.map((t) => t.ID)).toEqual(
      expect.arrayContaining([THR_OUTLOOK_ID, THR_TEAMS_ID, THR_GMAIL_ID]),
    );

    const threadRes = await svc.GetThread(harness.Provider, alice, THR_OUTLOOK_ID);
    expect(threadRes.ErrorCode).toBeUndefined();
    expect(threadRes.Thread?.ID).toBe(THR_OUTLOOK_ID);
    expect(threadRes.Messages).toHaveLength(1);
    expect(harness.BindingQuerySpy).not.toHaveBeenCalled();
  });

  it('allows a bound agent (Pepper with active MJ: User Connected Account Bindings row for M365) to read Outlook and Teams threads cleanly', async () => {
    const harness = createBindingTestHarness({
      Bindings: [
        {
          ID: BINDING_PEPPER_M365_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_PEPPER_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      ],
    });
    const alice = makeUser(USER_ALICE_ID);
    const aiSpy = vi.spyOn(InboxAIService.prototype, 'GenerateDraftReply').mockResolvedValue({
      Success: true,
      Subject: 'Re: Q4 Board Deck Confidential',
      BodyPlainText: 'Drafted reply from Pepper.',
      Cautions: [],
    });
    try {
      const svc = new InboxService({ HmacSecret: TEST_SECRET });

      const resolved = await ResolveAgentAccessibleInboxAccounts(harness.Provider, alice, AGENT_PEPPER_ID);
      expect(resolved.FailClosedAllConnectedUnbound).toBe(false);
      expect(resolved.BoundConnectedAccountIDs.Has(UCA_M365_ID)).toBe(true);
      expect(resolved.AccessibleAccountIDs.Has(ACCT_OUTLOOK_ID)).toBe(true);
      expect(resolved.AccessibleAccountIDs.Has(ACCT_TEAMS_ID)).toBe(true);
      expect(resolved.AccessibleAccountIDs.Has(ACCT_COLLAB_ID)).toBe(true);
      expect(resolved.AccessibleAccountIDs.Has(ACCT_GMAIL_ID)).toBe(false);

      const outlookThread = await svc.GetThread(harness.Provider, alice, THR_OUTLOOK_ID, AGENT_PEPPER_ID);
      expect(outlookThread.ErrorCode).toBeUndefined();
      expect(outlookThread.Thread?.ID).toBe(THR_OUTLOOK_ID);
      expect(outlookThread.Messages).toHaveLength(1);

      const teamsThread = await svc.GetThread(harness.Provider, alice, THR_TEAMS_ID, AGENT_PEPPER_ID);
      expect(teamsThread.ErrorCode).toBeUndefined();
      expect(teamsThread.Thread?.ID).toBe(THR_TEAMS_ID);

      const draftRes = await svc.DraftReply(harness.Provider, alice, {
        ThreadID: THR_OUTLOOK_ID,
        Instructions: 'Confirm receipt',
        PersistDraft: true,
        TrustedAgentID: AGENT_PEPPER_ID,
      });
      expect(draftRes.Success).toBe(true);
      expect(draftRes.BodyPlainText).toBe('Drafted reply from Pepper.');

      const explainRes = await svc.ExplainThreadTriage(harness.Provider, alice, THR_OUTLOOK_ID, AGENT_PEPPER_ID);
      expect(explainRes.Success).toBe(true);
      expect(explainRes.Found).toBe(true);
    } finally {
      aiSpy.mockRestore();
    }
  });

  it('blocks an unbound agent (Sage) with AGENT_NOT_BOUND and ZERO leakage across Search, GetThread, DraftReply, Send, ProviderAction, Explain, Simulate, Categorize, Snooze, Attach, and TriageThread', async () => {
    const harness = createBindingTestHarness({ Bindings: [] });
    const alice = makeUser(USER_ALICE_ID);
    const draftAiSpy = vi.spyOn(InboxAIService.prototype, 'GenerateDraftReply');
    const triageAiSpy = vi.spyOn(InboxAIService.prototype, 'TriageMessage');

    // 1. Search Inbox Messages Action (both empty and non-empty query)
    for (const query of ['', 'Confidential']) {
      const searchParams = buildActionParams(harness.Provider, alice, { Query: query, Limit: 25 }, AGENT_SAGE_ID);
      const searchAction = new SearchInboxMessagesAction();
      const searchResult = await searchAction.Run(searchParams);
      expect(searchResult.Success).toBe(false);
      expect(searchResult.ResultCode).toBe('AGENT_NOT_BOUND');
      expect(readOutputParam(searchParams, 'ThreadsJSON')).toBeUndefined();

      const bindingReq = readOutputParam<{
        ErrorCode: string;
        AgentID: string;
        AccountTypeCode: string;
        ConnectedAccountID: string;
        RequiredScopes: string[];
        UnboundAccounts: Array<{ AccountID: string; ConnectedAccountID: string; ProviderName: string; DisplayLabel: string }>;
      }>(searchParams, 'BindingRequestJSON');
      expect(bindingReq?.ErrorCode).toBe('AGENT_NOT_BOUND');
      expect(bindingReq?.AgentID).toBe(AGENT_SAGE_ID);
      expect(bindingReq?.AccountTypeCode).toBe('microsoft365');
      expect(bindingReq?.ConnectedAccountID).toBe(UCA_M365_ID);
      expect(bindingReq?.RequiredScopes).toEqual(expect.arrayContaining(['Mail.ReadWrite', 'Chat.Read']));
      expect(bindingReq?.UnboundAccounts.map((u) => u.AccountID)).toEqual(
        expect.arrayContaining([ACCT_OUTLOOK_ID, ACCT_TEAMS_ID, ACCT_GMAIL_ID]),
      );

      // Verify #8305 StructuredErrorJSON & #8302 ActionableCommandJSON wire contract
      const structuredRaw = readOutputParam<string>(searchParams, 'StructuredErrorJSON');
      expect(typeof structuredRaw).toBe('string');
      const structured = JSON.parse(structuredRaw!) as { Code: string; PolicyField: string; AccountTypeCode: string; ConnectedAccountID: string };
      expect(structured.Code).toBe('AGENT_NOT_BOUND');
      expect(structured.PolicyField).toBe('ConnectedAccountBinding');
      expect(structured.AccountTypeCode).toBe('microsoft365');
      expect(structured.ConnectedAccountID).toBe(UCA_M365_ID);

      const cmdRaw = readOutputParam<string>(searchParams, 'ActionableCommandJSON');
      expect(typeof cmdRaw).toBe('string');
      const cmd = JSON.parse(cmdRaw!) as { type: string; entityName: string; parameters: { tab: string; agent: string } };
      expect(cmd.type).toBe('open:resource');
      expect(cmd.entityName).toBe('My Agents');
      expect(cmd.parameters.tab).toBe('connected-accounts');
      expect(cmd.parameters.agent).toBe(AGENT_SAGE_ID);
    }

    // 2. Get Inbox Thread Action
    const getParams = buildActionParams(harness.Provider, alice, { ThreadID: THR_OUTLOOK_ID }, AGENT_SAGE_ID);
    const getResult = await new GetInboxThreadAction().Run(getParams);
    expect(getResult.Success).toBe(false);
    expect(getResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(getParams, 'ThreadJSON')).toBeUndefined();
    expect(readOutputParam<{ UnboundAccounts: Array<{ AccountID: string }> }>(getParams, 'BindingRequestJSON')?.UnboundAccounts).toHaveLength(1);

    // 3. Draft Inbox Reply Action — must fail closed BEFORE calling LLM
    const draftParams = buildActionParams(harness.Provider, alice, { ThreadID: THR_OUTLOOK_ID, Instructions: 'Say hello' }, AGENT_SAGE_ID);
    const draftResult = await new DraftInboxReplyAction().Run(draftParams);
    expect(draftResult.Success).toBe(false);
    expect(draftResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(draftParams, 'DraftBody')).toBeUndefined();
    expect(readOutputParam(draftParams, 'DraftMessageID')).toBeUndefined();
    expect(draftAiSpy).not.toHaveBeenCalled();

    // 4. Send Inbox Message Action — must fail closed BEFORE creating any draft/approval
    const sendParams = buildActionParams(
      harness.Provider,
      alice,
      {
        AccountID: ACCT_OUTLOOK_ID,
        ThreadID: THR_OUTLOOK_ID,
        RecipientsJSON: JSON.stringify([{ Address: 'chair@example.org', Role: 'To' }]),
        Subject: 'Re: Q4',
        BodyPlainText: 'Unauthorized send attempt',
        MessageKind: 'Reply',
      },
      AGENT_SAGE_ID,
    );
    const sendResult = await new SendInboxMessageAction().Run(sendParams);
    expect(sendResult.Success).toBe(false);
    expect(sendResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(sendParams, 'MessageID')).toBeUndefined();

    // 5. Execute Inbox Provider Action Action
    const execParams = buildActionParams(
      harness.Provider,
      alice,
      { ThreadID: THR_OUTLOOK_ID, SemanticAlias: 'FlagForFollowUp' },
      AGENT_SAGE_ID,
    );
    const execResult = await new ExecuteInboxProviderActionAction().Run(execParams);
    expect(execResult.Success).toBe(false);
    expect(execResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(execParams, 'ResultJSON')).toBeUndefined();

    // 6. Explain Inbox Thread Triage Action
    const explainParams = buildActionParams(harness.Provider, alice, { ThreadID: THR_TEAMS_ID }, AGENT_SAGE_ID);
    const explainResult = await new ExplainInboxThreadTriageAction().Run(explainParams);
    expect(explainResult.Success).toBe(false);
    expect(explainResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(explainParams, 'ProvenanceJSON')).toBeUndefined();

    // 7. Simulate, Apply & Rollback Inbox Triage Plan Actions
    const simParams = buildActionParams(harness.Provider, alice, { SampleSize: 10 }, AGENT_SAGE_ID);
    const simResult = await new SimulateInboxTriagePlanAction().Run(simParams);
    expect(simResult.Success).toBe(false);
    expect(simResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(simParams, 'SimulationResultJSON')).toBeUndefined();

    const applyParams = buildActionParams(
      harness.Provider,
      alice,
      { ProposedRulesJSON: '{not-valid-json', ProposedSteeringText: 'Always flag VIP threads.' },
      AGENT_SAGE_ID,
    );
    const applyResult = await new ApplyInboxTriagePlanAction().Run(applyParams);
    expect(applyResult.Success).toBe(false);
    // Gate runs BEFORE ProposedRulesJSON validation so unbound agents get AGENT_NOT_BOUND, not INVALID_RULES.
    expect(applyResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(applyParams, 'PlanRevisionID')).toBeUndefined();
    expect(readOutputParam(applyParams, 'BindingRequestJSON')).toBeDefined();

    const rollbackParams = buildActionParams(harness.Provider, alice, {}, AGENT_SAGE_ID);
    const rollbackResult = await new RollbackInboxTriagePlanAction().Run(rollbackParams);
    expect(rollbackResult.Success).toBe(false);
    expect(rollbackResult.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(readOutputParam(rollbackParams, 'RollbackResultJSON')).toBeUndefined();
    expect(readOutputParam(rollbackParams, 'BindingRequestJSON')).toBeDefined();

    // 8. Categorize, Snooze, Attach Actions
    const catParams = buildActionParams(harness.Provider, alice, { ThreadID: THR_OUTLOOK_ID, Priority: 'High' }, AGENT_SAGE_ID);
    expect((await new CategorizeAndTagInboxThreadAction().Run(catParams)).ResultCode).toBe('AGENT_NOT_BOUND');

    const snoozeParams = buildActionParams(harness.Provider, alice, { ThreadID: THR_OUTLOOK_ID, Operation: 'Archive' }, AGENT_SAGE_ID);
    expect((await new SnoozeOrArchiveInboxThreadAction().Run(snoozeParams)).ResultCode).toBe('AGENT_NOT_BOUND');

    const attachParams = buildActionParams(
      harness.Provider,
      alice,
      { ThreadID: THR_OUTLOOK_ID, TargetEntityName: 'Customers', TargetRecordID: 'cust-1', Mode: 'Private Link' },
      AGENT_SAGE_ID,
    );
    expect((await new AttachInboxMessageToRecordAction().Run(attachParams)).ResultCode).toBe('AGENT_NOT_BOUND');

    // 9. TriageThread directly on InboxService
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const triageRes = await svc.TriageThread(harness.Provider, alice, THR_OUTLOOK_ID, AGENT_SAGE_ID);
    expect(triageRes.Success).toBe(false);
    expect(triageRes.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(triageRes.BindingDenial?.AgentID).toBe(AGENT_SAGE_ID);
    expect(triageAiSpy).not.toHaveBeenCalled();

    // Zero DB writes occurred across all blocked calls
    expect(harness.SaveSpy).not.toHaveBeenCalled();
    draftAiSpy.mockRestore();
    triageAiSpy.mockRestore();
  });

  it('treats paused/disabled bindings (IsEnabled=false), empty/invalid AllowedScopesJSON, wrong owner, and non-agent targets strictly as unbound (fail-closed)', async () => {
    const alice = makeUser(USER_ALICE_ID);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    const invalidBindingCases: Array<{ Label: string; Binding: FakeRow }> = [
      {
        Label: 'IsEnabled = false (paused)',
        Binding: {
          ID: BINDING_SAGE_PAUSED_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_SAGE_ID,
          IsEnabled: false,
          AllowedScopesJSON: null,
        },
      },
      {
        Label: 'explicit empty AllowedScopesJSON []',
        Binding: {
          ID: BINDING_SAGE_PAUSED_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_SAGE_ID,
          IsEnabled: true,
          AllowedScopesJSON: '[]',
        },
      },
      {
        Label: 'malformed wildcard AllowedScopesJSON ["*"]',
        Binding: {
          ID: BINDING_SAGE_PAUSED_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_SAGE_ID,
          IsEnabled: true,
          AllowedScopesJSON: '["*"]',
        },
      },
      {
        Label: 'non-agent polymorphic TargetEntity (MJ: Applications)',
        Binding: {
          ID: BINDING_SAGE_PAUSED_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_APPLICATIONS_ID,
          TargetEntity: 'MJ: Applications',
          TargetRecordID: AGENT_SAGE_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      },
      {
        Label: 'different owner UserID (Bob)',
        Binding: {
          ID: BINDING_SAGE_PAUSED_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_BOB_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_SAGE_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      },
    ];

    for (const testCase of invalidBindingCases) {
      const harness = createBindingTestHarness({ Bindings: [testCase.Binding] });
      const searchRes = await svc.Search(harness.Provider, alice, { Query: 'Confidential', TrustedAgentID: AGENT_SAGE_ID });
      expect(searchRes.ErrorCode, testCase.Label).toBe('AGENT_NOT_BOUND');
      expect(searchRes.Threads, testCase.Label).toHaveLength(0);

      const getRes = await svc.GetThread(harness.Provider, alice, THR_OUTLOOK_ID, AGENT_SAGE_ID);
      expect(getRes.ErrorCode, testCase.Label).toBe('AGENT_NOT_BOUND');
      expect(getRes.Thread, testCase.Label).toBeNull();
    }
  });

  it('enforces scope-narrowed bindings (Mail.ReadWrite allows Outlook while blocking TeamsDelegatedChat)', async () => {
    const harness = createBindingTestHarness({
      Bindings: [
        {
          ID: BINDING_PEPPER_M365_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_PEPPER_ID,
          IsEnabled: true,
          AllowedScopesJSON: JSON.stringify(['Mail.ReadWrite']),
        },
      ],
    });
    const alice = makeUser(USER_ALICE_ID);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    const outlookRes = await svc.GetThread(harness.Provider, alice, THR_OUTLOOK_ID, AGENT_PEPPER_ID);
    expect(outlookRes.ErrorCode).toBeUndefined();
    expect(outlookRes.Thread?.ID).toBe(THR_OUTLOOK_ID);

    const teamsRes = await svc.GetThread(harness.Provider, alice, THR_TEAMS_ID, AGENT_PEPPER_ID);
    expect(teamsRes.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(teamsRes.Thread).toBeNull();
    expect(teamsRes.BindingDenial?.UnboundAccounts[0]?.AccountID).toBe(ACCT_TEAMS_ID);
  });

  it('constrains a partially bound agent (bound to M365, NOT Gmail) to ONLY bound + native threads in Search/Simulate and returns AGENT_NOT_BOUND on Gmail ThreadID or AccountID', async () => {
    const harness = createBindingTestHarness({
      Bindings: [
        {
          ID: BINDING_PARTIAL_M365_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_PARTIAL_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      ],
    });
    const alice = makeUser(USER_ALICE_ID);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const stubDriver = new StubProviderActionDriver();
    vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockReturnValue(stubDriver);

    // 1. Search matching "Confidential" across all accounts returns Outlook + Teams ONLY — ZERO Gmail leakage!
    const searchRes = await svc.Search(harness.Provider, alice, { Query: 'Confidential', TrustedAgentID: AGENT_PARTIAL_ID });
    expect(searchRes.ErrorCode).toBeUndefined();
    const foundIds = searchRes.Threads.map((t) => t.ID);
    expect(foundIds).toEqual(expect.arrayContaining([THR_OUTLOOK_ID, THR_TEAMS_ID]));
    expect(foundIds).not.toContain(THR_GMAIL_ID);

    // 2. Search with query that ONLY matches Gmail returns 0 results (never leaks Gmail snippet)
    const gmailOnlySearch = await svc.Search(harness.Provider, alice, { Query: 'Banking Alert', TrustedAgentID: AGENT_PARTIAL_ID });
    expect(gmailOnlySearch.ErrorCode).toBeUndefined();
    expect(gmailOnlySearch.Threads).toHaveLength(0);

    // 3. Search explicitly requesting AccountID = ACCT_GMAIL_ID fails closed with AGENT_NOT_BOUND for Google
    const explicitGmailSearch = await svc.Search(harness.Provider, alice, {
      AccountID: ACCT_GMAIL_ID,
      Query: 'Banking',
      TrustedAgentID: AGENT_PARTIAL_ID,
    });
    expect(explicitGmailSearch.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(explicitGmailSearch.BindingDenial?.PrimaryAccountTypeCode).toBe('google');
    expect(explicitGmailSearch.BindingDenial?.PrimaryConnectedAccountID).toBe(UCA_GMAIL_ID);

    // 4. SimulateTriagePlan evaluates ONLY accessible accounts (Outlook, Teams, Collaboration — never Gmail)
    const simRes = await svc.SimulateTriagePlan(harness.Provider, alice, {
      SampleSize: 20,
      TrustedAgentID: AGENT_PARTIAL_ID,
    });
    expect(simRes.Success).toBe(true);
    expect(simRes.Threads.map((t) => t.ThreadID)).not.toContain(THR_GMAIL_ID);
    expect(simRes.Threads.map((t) => t.ThreadID)).toEqual(expect.arrayContaining([THR_OUTLOOK_ID, THR_TEAMS_ID, THR_COLLAB_ID]));

    // 5. Targeting Gmail ThreadID fails closed with AGENT_NOT_BOUND naming ONLY Google/Gmail
    const gmailThread = await svc.GetThread(harness.Provider, alice, THR_GMAIL_ID, AGENT_PARTIAL_ID);
    expect(gmailThread.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(gmailThread.Thread).toBeNull();
    expect(gmailThread.BindingDenial?.UnboundAccounts).toEqual([
      expect.objectContaining({
        AccountID: ACCT_GMAIL_ID,
        ConnectedAccountID: UCA_GMAIL_ID,
        ProviderName: 'Google',
        AccountTypeCode: 'google',
        DisplayLabel: 'Alice Gmail',
      }),
    ]);

    // 6. ExecuteProviderAction succeeds on bound Outlook thread and fails closed on unbound Gmail thread
    const okExec = await svc.ExecuteProviderAction(harness.Provider, alice, {
      ThreadID: THR_OUTLOOK_ID,
      SemanticAlias: 'FlagForFollowUp',
      TrustedAgentID: AGENT_PARTIAL_ID,
    });
    expect(okExec.Success).toBe(true);
    expect(stubDriver.ExecuteSpy).toHaveBeenCalledTimes(1);

    const blockedExec = await svc.ExecuteProviderAction(harness.Provider, alice, {
      ThreadID: THR_GMAIL_ID,
      SemanticAlias: 'FlagForFollowUp',
      TrustedAgentID: AGENT_PARTIAL_ID,
    });
    expect(blockedExec.Success).toBe(false);
    expect(blockedExec.ErrorCode).toBe('AGENT_NOT_BOUND');
  });

  it('keeps native MJCollaboration accounts (no UserConnectedAccountID) accessible without connected-account bindings', async () => {
    const collabOnlyAccounts = defaultSeedAccounts().filter((a) => UUIDsEqual(a.ID, ACCT_COLLAB_ID));
    const harness = createBindingTestHarness({ Bindings: [], Accounts: collabOnlyAccounts });
    const alice = makeUser(USER_ALICE_ID);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    const searchRes = await svc.Search(harness.Provider, alice, { Query: 'Collaboration', TrustedAgentID: AGENT_SAGE_ID });
    expect(searchRes.ErrorCode).toBeUndefined();
    expect(searchRes.Threads.map((t) => t.ID)).toEqual([THR_COLLAB_ID]);

    const threadRes = await svc.GetThread(harness.Provider, alice, THR_COLLAB_ID, AGENT_SAGE_ID);
    expect(threadRes.ErrorCode).toBeUndefined();
    expect(threadRes.Thread?.ID).toBe(THR_COLLAB_ID);
  });

  it('preserves cross-user isolation (returns NOT_FOUND rather than AGENT_NOT_BOUND for another user thread) and fails closed on binding DB lookup errors', async () => {
    const alice = makeUser(USER_ALICE_ID);

    // Cross-user thread must return plain NOT_FOUND, never leaking Bob's connected account details
    const normalHarness = createBindingTestHarness({ Bindings: [] });
    const getParams = buildActionParams(normalHarness.Provider, alice, { ThreadID: THR_BOB_OUTLOOK_ID }, AGENT_SAGE_ID);
    const getRes = await new GetInboxThreadAction().Run(getParams);
    expect(getRes.Success).toBe(false);
    expect(getRes.ResultCode).toBe('NOT_FOUND');
    expect(readOutputParam(getParams, 'BindingRequestJSON')).toBeUndefined();

    // Binding lookup DB failure MUST fail closed (never grant access to connected accounts)
    const failingHarness = createBindingTestHarness({
      FailBindingsLookup: true,
      Bindings: [
        {
          ID: BINDING_PEPPER_M365_ID,
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_PEPPER_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      ],
    });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const searchRes = await svc.Search(failingHarness.Provider, alice, { Query: 'Confidential', TrustedAgentID: AGENT_PEPPER_ID });
    expect(searchRes.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(searchRes.Threads).toHaveLength(0);
  });

  it('refuses user-wide Apply and Rollback Inbox Triage Plan when an agent has only partial OAuth account bindings (M1)', async () => {
    const alice = makeUser(USER_ALICE_ID);
    const harness = createBindingTestHarness({
      // Bind M365 ONLY; leave Alice's Gmail connected account UNBOUND!
      Bindings: [
        {
          ID: '83000000-0000-4000-8000-000000000099',
          UserConnectedAccountID: UCA_M365_ID,
          UserID: USER_ALICE_ID,
          TargetEntityID: ENTITY_AI_AGENTS_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: AGENT_PARTIAL_ID,
          IsEnabled: true,
          AllowedScopesJSON: null,
        },
      ],
    });

    const applyParams = buildActionParams(
      harness.Provider,
      alice,
      { ProposedSteeringText: 'Auto-archive newsletters across all accounts' },
      AGENT_PARTIAL_ID,
    );
    const applyRes = await new ApplyInboxTriagePlanAction().Run(applyParams);
    expect(applyRes.Success).toBe(false);
    expect(applyRes.ResultCode).toBe('AGENT_NOT_BOUND');
    const applyBindingReq = readOutputParam(applyParams, 'BindingRequestJSON') as {
      UnboundAccounts: Array<{ AccountID: string }>;
    };
    expect(applyBindingReq.UnboundAccounts.some((a) => UUIDsEqual(a.AccountID, ACCT_GMAIL_ID))).toBe(true);

    const rollbackParams = buildActionParams(harness.Provider, alice, {}, AGENT_PARTIAL_ID);
    const rollbackRes = await new RollbackInboxTriagePlanAction().Run(rollbackParams);
    expect(rollbackRes.Success).toBe(false);
    expect(rollbackRes.ResultCode).toBe('AGENT_NOT_BOUND');
    expect(harness.SaveSpy).not.toHaveBeenCalled();
  });

  it('Layer 1 metadata audit: Chief of Staff owns Inbox Management skill, Sage holds zero direct Inbox actions, and M365 includes ChatMessage.Send', () => {
    const repoRoot = path.resolve(process.cwd(), '../../..');
    const cosSkillPath = path.join(repoRoot, 'metadata/ai-agent-skills/.chief-of-staff-inbox-management.json');
    const sagePath = path.join(repoRoot, 'metadata/agents/.sage-agent.json');
    const accountTypesPath = path.join(repoRoot, 'metadata/user-connected-account-types/.user-connected-account-types.json');

    const cosSkill = JSON.parse(fs.readFileSync(cosSkillPath, 'utf8')) as Array<{
      fields: { AgentID: string; SkillID: string; Status: string };
    }>;
    expect(cosSkill).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fields: expect.objectContaining({
            AgentID: '@lookup:MJ: AI Agents.Name=Chief of Staff',
            SkillID: '@lookup:MJ: AI Skills.Name=Inbox Management',
            Status: 'Active',
          }),
        }),
      ]),
    );

    const sageRecords = JSON.parse(fs.readFileSync(sagePath, 'utf8')) as Array<{
      relatedEntities?: { 'MJ: AI Agent Actions'?: Array<{ fields: { ActionID: string } }> };
    }>;
    const sageActionIds = (sageRecords[0]?.relatedEntities?.['MJ: AI Agent Actions'] ?? []).map((a) => a.fields.ActionID);
    expect(sageActionIds.some((id) => /Inbox/i.test(id))).toBe(false);

    const accountTypes = JSON.parse(fs.readFileSync(accountTypesPath, 'utf8')) as Array<{
      fields: { Code: string; OAuthConfigJSON?: { availableScopes?: Array<{ scope: string; label: string }> } };
    }>;
    const m365 = accountTypes.find((t) => t.fields.Code === 'microsoft365');
    const chatSendScope = m365?.fields.OAuthConfigJSON?.availableScopes?.find((s) => s.scope === 'ChatMessage.Send');
    expect(chatSendScope).toBeDefined();
    expect(chatSendScope?.label).toBe('Teams Chats & DMs (Send & React)');
  });
});
