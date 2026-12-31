import { AllowInMemoryAccountSyncLeaseForTestProvider } from '../engine/inbox-account-sync-lease.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompositeKey,
  DatabaseProviderBase,
  WellKnownUserSource,
  type IMetadataProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import { SystemUserID } from '@memberjunction/generic-database-provider';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  BuildChunkedSqlNotInClauses,
  BuildEligibleCollaborationConversationSqlFilter,
  EvaluateCollaborationConversationScope,
  FilterAccessibleCollaborationConversationIds,
  HasReadableConversationScopeFields,
  INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE,
  InboxService,
  MJCollaborationInboxProvider,
  NormalizeCollaborationConversationTarget,
  ResolveKnownSystemUserIds,
  VerifyCollaborationConversationScope,
  VerifyCollaborationConversationScopeBatch,
  type InboxChannelProviderContext,
} from '../index.js';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';

const TEST_HMAC_SECRET = 'collab-scope-guard-test-hmac-secret-0123456789';
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

const USER_ALICE_ID = '11111111-1111-4111-8111-111111111101';
const USER_BOB_ID = '22222222-2222-4222-8222-222222222202';
const USER_CAROL_ID = '33333333-3333-4333-8333-333333333303';
const APP_EMBEDDED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CH_COLLAB_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const ACCT_ALICE_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const ACCT_BOB_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';

const CONV_GLOBAL_ID = 'e1000000-0000-4000-8000-000000000001';
const CONV_APP_SCOPED_ID = 'e2000000-0000-4000-8000-000000000002';
const CONV_BOTH_SCOPED_ID = 'e3000000-0000-4000-8000-000000000003';
const CONV_SYSTEM_OWNED_ID = 'e4000000-0000-4000-8000-000000000004';
const CONV_NULL_SCOPE_ID = 'e5000000-0000-4000-8000-000000000005';
const CONV_GLOBAL_WITH_APP_ID = 'e6000000-0000-4000-8000-000000000006';

const THR_GLOBAL_ID = 'f1000000-0000-4000-8000-000000000001';
const THR_LEGACY_APP_ID = 'f2000000-0000-4000-8000-000000000002';
const THR_LEGACY_SYS_ID = 'f3000000-0000-4000-8000-000000000003';

const MSG_GLOBAL_ID = 'a1000000-0000-4000-8000-000000000001';
const MSG_LEGACY_APP_ID = 'a2000000-0000-4000-8000-000000000002';
const MSG_LEGACY_APP_DRAFT_ID = 'a2000000-0000-4000-8000-000000000003';
const MSG_LEGACY_SYS_ID = 'a3000000-0000-4000-8000-000000000001';

type FakeRow = Record<string, unknown> & {
  ID: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  Load?: (id: string) => Promise<boolean>;
  GetAll?: () => Record<string, unknown>;
  PrimaryKey?: CompositeKey;
};

function makeUser(id: string, name: string, email: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: email,
    IsActive: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

function makePolicyRow(): FakeRow {
  return {
    ID: '90000000-0000-4000-8000-000000000001',
    ScopeLevel: 'Organization',
    Priority: 100,
    AllowAgentDrafting: true,
    AllowInternalAutoSend: true,
    RequireApprovalForExternal: true,
    MaxAutoSendsPerHour: 20,
    UndoWindowSeconds: 0,
    ReadDwellMs: 1500,
    BusyChatCollapseThreshold: 5,
    BodyRetentionDays: 90,
    EnableAITriage: false,
    ConfigJSON: JSON.stringify({ InternalDomains: ['example.org'] }),
    IsActive: true,
  };
}

function evalClause(row: FakeRow, clause: string): boolean {
  const c = stripOuterParens(clause);
  if (!c) return true;

  const isNullMatch = /^([A-Za-z0-9_]+)\s+IS\s+NULL$/i.exec(c);
  if (isNullMatch) {
    const val = row[isNullMatch[1]!];
    return val === null || val === undefined;
  }
  const isNotNullMatch = /^([A-Za-z0-9_]+)\s+IS\s+NOT\s+NULL$/i.exec(c);
  if (isNotNullMatch) {
    const val = row[isNotNullMatch[1]!];
    return val !== null && val !== undefined;
  }
  const inMatch = /^([A-Za-z0-9_]+)\s+(NOT\s+)?IN\s*\(([^)]+)\)$/i.exec(c);
  if (inMatch) {
    const field = inMatch[1]!;
    const negated = Boolean(inMatch[2]);
    const vals = inMatch[3]!
      .split(',')
      .map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
    const actual = String(row[field] ?? '').toLowerCase();
    const matched = vals.includes(actual);
    return negated ? !matched : matched;
  }
  const neqStrMatch = /^([A-Za-z0-9_]+)\s*<>\s*'([^']*)'$/i.exec(c);
  if (neqStrMatch) {
    const actual = String(row[neqStrMatch[1]!] ?? '').toLowerCase();
    return actual !== neqStrMatch[2]!.toLowerCase();
  }
  const eqStrMatch = /^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i.exec(c);
  if (eqStrMatch) {
    const actual = String(row[eqStrMatch[1]!] ?? '').toLowerCase();
    return actual === eqStrMatch[2]!.toLowerCase();
  }
  const eqNumMatch = /^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i.exec(c);
  if (eqNumMatch) {
    const raw = row[eqNumMatch[1]!];
    const num = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw ?? 0);
    return num === Number(eqNumMatch[2]);
  }
  const lowerEqMatch = /^LOWER\(([A-Za-z0-9_]+)\)\s*=\s*'([^']*)'$/i.exec(c);
  if (lowerEqMatch) {
    const actual = String(row[lowerEqMatch[1]!] ?? '').toLowerCase();
    return actual === lowerEqMatch[2]!.toLowerCase();
  }
  const likeMatch = /^(?:LOWER\()?([A-Za-z0-9_]+)\)?\s+LIKE\s+'%([^']*)%'(?:\s+ESCAPE\s+'[^']*')?$/i.exec(c);
  if (likeMatch) {
    const actual = String(row[likeMatch[1]!] ?? '').toLowerCase();
    return actual.includes(likeMatch[2]!.toLowerCase());
  }
  const lteMatch = /^([A-Za-z0-9_]+)\s*<=\s*'([^']*)'$/i.exec(c);
  if (lteMatch) {
    const raw = row[lteMatch[1]!];
    if (!raw) return false;
    return new Date(raw as string | Date).getTime() <= new Date(lteMatch[2]!).getTime();
  }
  return true;
}

function splitTopLevel(expr: string, op: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let last = 0;
  const upper = expr.toUpperCase();
  const token = ' ' + op + ' ';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'") {
      inStr = !inStr;
    } else if (!inStr) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && upper.startsWith(token, i)) {
        parts.push(expr.slice(last, i).trim());
        i += token.length - 1;
        last = i + 1;
      }
    }
  }
  parts.push(expr.slice(last).trim());
  return parts.filter(Boolean);
}

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let inStr = false;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "'") inStr = !inStr;
      else if (!inStr) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0 && i < s.length - 1) {
            wrapsAll = false;
            break;
          }
        }
      }
    }
    if (!wrapsAll) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function matchesFilter(row: FakeRow, extraFilter: string | undefined): boolean {
  if (!extraFilter || !extraFilter.trim()) return true;
  const clean = stripOuterParens(extraFilter);
  const andParts = splitTopLevel(clean, 'AND');
  if (andParts.length > 1) {
    return andParts.every((p) => matchesFilter(row, p));
  }
  const orParts = splitTopLevel(clean, 'OR');
  if (orParts.length > 1) {
    return orParts.some((p) => matchesFilter(row, p));
  }
  return evalClause(row, clean);
}

function createInMemoryScopeProvider(options: {
  tables: Record<string, FakeRow[]>;
  ignoreConversationSqlFilter?: boolean;
  deniedConversationReadFields?: ReadonlyArray<string>;
  failConversationLookup?: boolean;
  onRunView?: (params: RunViewParams, user?: UserInfo) => void;
}): IMetadataProvider {
  let seq = 1;
  const { tables } = options;

  const hydrate = (entityName: string, row: FakeRow): FakeRow => {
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
    row['InnerLoad'] = async (ck: CompositeKey) => {
      const id = String(ck.KeyValuePairs[0]?.Value ?? '');
      return row.Load!(id);
    };
    return row;
  };

  for (const [entityName, rows] of Object.entries(tables)) {
    for (const r of rows) hydrate(entityName, r);
  }

  const deniedConvFields = new Set(
    (options.deniedConversationReadFields ?? []).map((f) => f.toLowerCase()),
  );

  const runSingle = async (
    params: RunViewParams,
    contextUser?: UserInfo,
  ): Promise<RunViewResult<FakeRow>> => {
    options.onRunView?.(params, contextUser);
    if (params.EntityName === 'MJ: Conversations' && options.failConversationLookup) {
      return {
        Success: false,
        Results: [],
        TotalRowCount: 0,
        RowCount: 0,
        UserViewRunID: '',
        ExecutionTime: 0,
        ErrorMessage: 'Simulated conversation query failure',
      };
    }

    const allRows = tables[params.EntityName ?? ''] ?? [];
    const skipFilter =
      params.EntityName === 'MJ: Conversations' &&
      options.ignoreConversationSqlFilter === true;

    let filtered = skipFilter
      ? [...allRows]
      : allRows.filter((row) => matchesFilter(row, params.ExtraFilter));

    const total = filtered.length;
    if (typeof params.StartRow === 'number' && params.StartRow > 0) {
      filtered = filtered.slice(params.StartRow);
    }
    if (typeof params.MaxRows === 'number' && params.MaxRows > 0) {
      filtered = filtered.slice(0, params.MaxRows);
    }

    const results = filtered.map((r) => {
      if (params.ResultType === 'simple' && params.Fields && params.Fields.length > 0) {
        const projected: Record<string, unknown> = {};
        for (const f of params.Fields) {
          if (params.EntityName === 'MJ: Conversations' && deniedConvFields.has(f.toLowerCase())) {
            continue;
          }
          if (Object.prototype.hasOwnProperty.call(r, f)) {
            projected[f] = r[f];
          }
        }
        return projected as FakeRow;
      }
      return hydrate(params.EntityName ?? '', r);
    });

    return {
      Success: true,
      Results: results,
      TotalRowCount: total,
      RowCount: results.length,
      UserViewRunID: '',
      ExecutionTime: 0,
      ErrorMessage: '',
    };
  };

  const provider = {
    Entities: [],
    EntityByName: (name: string) => {
      if (name === 'MJ: Conversations' && deniedConvFields.size > 0) {
        return {
          ID: 'conv-entity-id',
          Name: 'MJ: Conversations',
          FirstPrimaryKey: { Name: 'ID' },
          FieldLevelSecurityApplies: true,
          get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
          CheckPermissions: () => true,
          get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
          GetDeniedReadFields: () => deniedConvFields,
          GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
        };
      }
      return {
        ID: `ent-${name}`,
        Name: name,
        FirstPrimaryKey: { Name: 'ID' },
        FieldLevelSecurityApplies: false,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        CheckPermissions: () => true,
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: () => new Set<string>(),
        GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
      };
    },
    GetEntityObject: async (entityName: string) => {
      const id = `70000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
      const defaults: Record<string, unknown> =
        entityName === 'MJ: Inbox Threads' ? { DeletionState: 'Active' } : {};
      return hydrate(entityName, { ...defaults, ID: id });
    },
    RunView: runSingle,
    RunViews: async (paramsList: RunViewParams[], contextUser?: UserInfo) =>
      Promise.all(paramsList.map((p) => runSingle(p, contextUser))),
  };
  const typedProvider = provider as unknown as IMetadataProvider;
  AllowInMemoryAccountSyncLeaseForTestProvider(typedProvider);
  return typedProvider;
}

function buildCollabProviderContext(
  provider: IMetadataProvider,
  user: UserInfo,
  account: FakeRow,
  channelType: FakeRow,
): InboxChannelProviderContext {
  return {
    Provider: provider,
    Principal: {
      UserID: user.ID,
      ContextUser: user,
      IsSystem: false,
    },
    Account: account as unknown as MJInboxAccountEntity,
    ChannelType: channelType as unknown as MJInboxChannelTypeEntity,
    HmacSecret: TEST_HMAC_SECRET,
    InternalDomains: ['example.org'],
  };
}

function buildSeedTables(): Record<string, FakeRow[]> {
  const now = new Date('2026-12-30T10:00:00.000Z');
  return {
    'MJ: Inbox Governance Policies': [makePolicyRow()],
    'MJ: Inbox Channel Types': [
      {
        ID: CH_COLLAB_ID,
        Name: 'MJCollaboration',
        DisplayName: 'MJ Collaboration',
        DriverClass: 'MJCollaboration',
        Category: 'First Party',
        IsActive: true,
        CapabilitiesJSON: JSON.stringify({ Shape: 'Conversation' }),
      },
    ],
    'MJ: Inbox Accounts': [
      {
        ID: ACCT_ALICE_ID,
        ChannelTypeID: CH_COLLAB_ID,
        OwnerUserID: USER_ALICE_ID,
        AccountScope: 'Native Virtual',
        DisplayLabel: 'Alice Collaboration',
        AddressOrHandle: 'alice@example.org',
        IsActive: true,
      },
      {
        ID: ACCT_BOB_ID,
        ChannelTypeID: CH_COLLAB_ID,
        OwnerUserID: USER_BOB_ID,
        AccountScope: 'Native Virtual',
        DisplayLabel: 'Bob Collaboration',
        AddressOrHandle: 'bob@example.org',
        IsActive: true,
      },
    ],
    'MJ: Users': [
      { ID: USER_ALICE_ID, Name: 'Alice Example', Email: 'alice@example.org', IsActive: true },
      { ID: USER_BOB_ID, Name: 'Bob Example', Email: 'bob@example.org', IsActive: true },
      { ID: USER_CAROL_ID, Name: 'Carol Example', Email: 'carol@example.org', IsActive: true },
      { ID: SystemUserID, Name: 'System', Email: 'system@example.org', IsActive: true },
    ],
    'MJ: Conversations': [
      {
        ID: CONV_GLOBAL_ID,
        UserID: USER_ALICE_ID,
        ApplicationScope: 'Global',
        ApplicationID: null,
        Name: 'Ad-Hoc Global Team Chat',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
      {
        ID: CONV_APP_SCOPED_ID,
        UserID: SystemUserID,
        ApplicationScope: 'Application',
        ApplicationID: APP_EMBEDDED_ID,
        Name: 'Application Embedded Room',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
      {
        ID: CONV_BOTH_SCOPED_ID,
        UserID: USER_ALICE_ID,
        ApplicationScope: 'Both',
        ApplicationID: APP_EMBEDDED_ID,
        Name: 'App Bound Both Scope Room',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
      {
        ID: CONV_SYSTEM_OWNED_ID,
        UserID: SystemUserID,
        ApplicationScope: 'Global',
        ApplicationID: null,
        Name: 'Legacy System Owned Room',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
      {
        ID: CONV_NULL_SCOPE_ID,
        UserID: USER_ALICE_ID,
        ApplicationScope: null,
        ApplicationID: null,
        Name: 'Malformed Null Scope Room',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
      {
        ID: CONV_GLOBAL_WITH_APP_ID,
        UserID: USER_ALICE_ID,
        ApplicationScope: 'Global',
        ApplicationID: APP_EMBEDDED_ID,
        Name: 'Inconsistent Global With AppID',
        IsArchived: false,
        __mj_UpdatedAt: now,
      },
    ],
    'MJ: Resource Permissions': [
      // Alice owns CONV_GLOBAL_ID, shared with Bob
      {
        ID: 'rp-global-bob',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_GLOBAL_ID,
        Type: 'User',
        UserID: USER_BOB_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      // Alice & Bob both have Edit permission on Application-scoped room
      {
        ID: 'rp-app-alice',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_APP_SCOPED_ID,
        Type: 'User',
        UserID: USER_ALICE_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      {
        ID: 'rp-app-bob',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_APP_SCOPED_ID,
        Type: 'User',
        UserID: USER_BOB_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      // Shared rows on Both / SystemOwned / NullScope / GlobalWithAppID
      {
        ID: 'rp-both-bob',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_BOTH_SCOPED_ID,
        Type: 'User',
        UserID: USER_BOB_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      {
        ID: 'rp-sys-alice',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_SYSTEM_OWNED_ID,
        Type: 'User',
        UserID: USER_ALICE_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      {
        ID: 'rp-null-bob',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_NULL_SCOPE_ID,
        Type: 'User',
        UserID: USER_BOB_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
      {
        ID: 'rp-global-app-bob',
        ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
        ResourceRecordID: CONV_GLOBAL_WITH_APP_ID,
        Type: 'User',
        UserID: USER_BOB_ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      },
    ],
    'MJ: Conversation Details': [
      {
        ID: 'cd-global-1',
        ConversationID: CONV_GLOBAL_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'Hello from Global ad-hoc chat',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
      {
        ID: 'cd-app-1',
        ConversationID: CONV_APP_SCOPED_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'Confidential application room message',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
      {
        ID: 'cd-both-1',
        ConversationID: CONV_BOTH_SCOPED_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'App bound Both message',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
      {
        ID: 'cd-sys-1',
        ConversationID: CONV_SYSTEM_OWNED_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'Legacy system-owned room message',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
      {
        ID: 'cd-null-1',
        ConversationID: CONV_NULL_SCOPE_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'Null scope message',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
      {
        ID: 'cd-global-app-1',
        ConversationID: CONV_GLOBAL_WITH_APP_ID,
        UserID: USER_BOB_ID,
        Role: 'User',
        Status: 'Complete',
        HiddenToUser: false,
        Message: 'Inconsistent Global+AppID message',
        __mj_CreatedAt: now,
        __mj_UpdatedAt: now,
      },
    ],
    'MJ: Inbox Threads': [],
    'MJ: Inbox Messages': [],
    'MJ: Inbox Rules': [],
    'MJ: Inbox Entity Links': [],
    'MJ: Inbox Entity Resolvers': [],
    'MJ: Inbox Agent Extensions': [],
    'MJ: Tags': [],
    'MJ: Tagged Items': [],
  };
}

function buildLegacySyncedTables(): Record<string, FakeRow[]> {
  const tables = buildSeedTables();
  const now = new Date('2026-12-30T10:05:00.000Z');
  tables['MJ: Inbox Threads'] = [
    {
      ID: THR_GLOBAL_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: CONV_GLOBAL_ID,
      Subject: 'Ad-Hoc Global Team Chat',
      Snippet: 'Hello from Global ad-hoc chat',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: now,
      MessageCount: 1,
    },
    {
      ID: THR_LEGACY_APP_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: CONV_APP_SCOPED_ID,
      Subject: 'Application Embedded Room',
      Snippet: 'Confidential application room message',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: now,
      MessageCount: 1,
    },
    {
      ID: THR_LEGACY_SYS_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderThreadID: CONV_SYSTEM_OWNED_ID,
      Subject: 'Legacy System Owned Room',
      Snippet: 'Legacy system-owned room message',
      Status: 'Open',
      DeletionState: 'Active',
      IsRead: false,
      IsExternalAudience: false,
      LastMessageAt: now,
      MessageCount: 1,
    },
  ];
  tables['MJ: Inbox Messages'] = [
    {
      ID: MSG_GLOBAL_ID,
      ThreadID: THR_GLOBAL_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'cd-global-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Bob Example',
      SenderAddress: 'bob@example.org',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice Example', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      Subject: 'Ad-Hoc Global Team Chat',
      BodyPlainText: 'Hello from Global ad-hoc chat',
      ReceivedAt: now,
      __mj_CreatedAt: now,
      IsDraft: false,
      OutboxState: 'None',
      MetadataJSON: '{}',
    },
    {
      ID: MSG_LEGACY_APP_ID,
      ThreadID: THR_LEGACY_APP_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'cd-app-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Bob Example',
      SenderAddress: 'bob@example.org',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice Example', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      Subject: 'Application Embedded Room',
      BodyPlainText: 'Confidential application room message',
      ReceivedAt: now,
      __mj_CreatedAt: now,
      IsDraft: false,
      OutboxState: 'None',
      MetadataJSON: '{}',
    },
    {
      ID: MSG_LEGACY_APP_DRAFT_ID,
      ThreadID: THR_LEGACY_APP_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'draft-legacy-app-1',
      Direction: 'Outbound',
      MessageKind: 'Reply',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Alice Example',
      SenderAddress: 'alice@example.org',
      RecipientsJSON: JSON.stringify([{ Name: 'Bob Example', Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
      Subject: 'Re: Application Embedded Room',
      BodyPlainText: 'Pre-existing draft reply',
      ReceivedAt: now,
      __mj_CreatedAt: now,
      IsDraft: true,
      OutboxState: 'None',
      MetadataJSON: '{}',
    },
    {
      ID: MSG_LEGACY_SYS_ID,
      ThreadID: THR_LEGACY_SYS_ID,
      AccountID: ACCT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'cd-sys-1',
      Direction: 'Inbound',
      MessageKind: 'Original',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Bob Example',
      SenderAddress: 'bob@example.org',
      RecipientsJSON: JSON.stringify([{ Name: 'Alice Example', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
      Subject: 'Legacy System Owned Room',
      BodyPlainText: 'Legacy system-owned room message',
      ReceivedAt: now,
      __mj_CreatedAt: now,
      IsDraft: false,
      OutboxState: 'None',
      MetadataJSON: '{}',
    },
  ];
  return tables;
}

describe('MJCollaborationInboxProvider ApplicationScope Isolation Guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Pure predicate and SQL filter invariants', () => {
    it('allows only unbound Global human-owned conversations and rejects every application/system/malformed state fail-closed', () => {
      const sysIds = new UUIDSet([SystemUserID]);

      expect(
        EvaluateCollaborationConversationScope(
          { ID: CONV_GLOBAL_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: null },
          sysIds,
        ),
      ).toEqual({ Allowed: true });

      // L1: Exact canonical enum match aligned with SQL (reject whitespace/case drift)
      for (const nonCanonical of ['  global ', 'global', 'GLOBAL', 'Global ']) {
        const ncVerdict = EvaluateCollaborationConversationScope(
          { ID: CONV_GLOBAL_ID, UserID: USER_ALICE_ID, ApplicationScope: nonCanonical, ApplicationID: null },
          sysIds,
        );
        expect(ncVerdict.Allowed).toBe(false);
        if (!ncVerdict.Allowed) {
          expect(ncVerdict.ReasonCode).toBe('MISSING_OR_INVALID_SCOPE');
        }
      }

      // Empty or whitespace ApplicationID must be rejected (only strict null is allowed)
      for (const badAppId of ['', '   ', undefined]) {
        const badAppVerdict = EvaluateCollaborationConversationScope(
          { ID: CONV_GLOBAL_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: badAppId as unknown as string | null },
          sysIds,
        );
        expect(badAppVerdict.Allowed).toBe(false);
      }

      // Application-scoped
      const appVerdict = EvaluateCollaborationConversationScope(
        { ID: CONV_APP_SCOPED_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Application', ApplicationID: APP_EMBEDDED_ID },
        sysIds,
      );
      expect(appVerdict.Allowed).toBe(false);
      if (!appVerdict.Allowed) {
        expect(appVerdict.ReasonCode).toBe('APPLICATION_SCOPED');
        expect(appVerdict.ScopeRestricted).toBe(true);
      }

      // Both-scoped (still bound to an Application)
      const bothVerdict = EvaluateCollaborationConversationScope(
        { ID: CONV_BOTH_SCOPED_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Both', ApplicationID: APP_EMBEDDED_ID },
        sysIds,
      );
      expect(bothVerdict.Allowed).toBe(false);
      if (!bothVerdict.Allowed) {
        expect(bothVerdict.ReasonCode).toBe('APPLICATION_BOUND');
        expect(bothVerdict.ScopeRestricted).toBe(true);
      }

      // Global with non-null ApplicationID
      const inconsistentVerdict = EvaluateCollaborationConversationScope(
        { ID: CONV_GLOBAL_WITH_APP_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: APP_EMBEDDED_ID },
        sysIds,
      );
      expect(inconsistentVerdict.Allowed).toBe(false);
      if (!inconsistentVerdict.Allowed) {
        expect(inconsistentVerdict.ReasonCode).toBe('APPLICATION_BOUND');
        expect(inconsistentVerdict.ScopeRestricted).toBe(true);
      }

      // Null / empty / undefined / unknown ApplicationScope or omitted ApplicationID -> fail closed
      for (const badRow of [
        { ID: 'c1', UserID: USER_ALICE_ID, ApplicationScope: null, ApplicationID: null },
        { ID: 'c2', UserID: USER_ALICE_ID, ApplicationScope: '', ApplicationID: null },
        { ID: 'c3', UserID: USER_ALICE_ID, ApplicationScope: '   ', ApplicationID: null },
        { ID: 'c4', UserID: USER_ALICE_ID, ApplicationScope: undefined, ApplicationID: null },
        { ID: 'c5', UserID: USER_ALICE_ID, ApplicationScope: 'UnknownScope', ApplicationID: null },
        { ID: 'c6', UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: undefined },
      ]) {
        const res = EvaluateCollaborationConversationScope(badRow, sysIds);
        expect(res.Allowed).toBe(false);
        if (!res.Allowed) {
          expect(res.ReasonCode).toBe('MISSING_OR_INVALID_SCOPE');
          expect(res.ScopeRestricted).toBe(false);
        }
      }

      // SystemUser-owned fallback (uppercase & lowercase UUID parity)
      for (const sysOwner of [SystemUserID.toLowerCase(), SystemUserID.toUpperCase()]) {
        const sysVerdict = EvaluateCollaborationConversationScope(
          { ID: CONV_SYSTEM_OWNED_ID, UserID: sysOwner, ApplicationScope: 'Global', ApplicationID: null },
          sysIds,
        );
        expect(sysVerdict.Allowed).toBe(false);
        if (!sysVerdict.Allowed) {
          expect(sysVerdict.ReasonCode).toBe('SYSTEM_OWNED');
          expect(sysVerdict.ScopeRestricted).toBe(true);
        }
      }

      // Missing owner
      const noOwner = EvaluateCollaborationConversationScope(
        { ID: 'c-no-owner', UserID: null, ApplicationScope: 'Global', ApplicationID: null },
        sysIds,
      );
      expect(noOwner.Allowed).toBe(false);
      if (!noOwner.Allowed) {
        expect(noOwner.ReasonCode).toBe('MISSING_OWNER');
      }
    });

    it('builds ANSI SQL Server + PostgreSQL compatible filter and honors custom WellKnownUserSource system users', async () => {
      const customSysId = '99999999-9999-4999-8999-999999999999';
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(
        makeUser(customSysId, 'Custom System', 'sys@example.org'),
      );
      const tables = buildSeedTables();
      const provider = createInMemoryScopeProvider({ tables });

      const resolved = await ResolveKnownSystemUserIds(provider);
      expect(resolved.Ok).toBe(true);
      if (resolved.Ok) {
        expect(resolved.SystemUserIds.Has(SystemUserID)).toBe(true);
        expect(resolved.SystemUserIds.Has(customSysId)).toBe(true);

        const filter = BuildEligibleCollaborationConversationSqlFilter(resolved.SystemUserIds);
        expect(filter).toContain("ApplicationScope = 'Global'");
        expect(filter).toContain('ApplicationID IS NULL');
        expect(filter).toContain('UserID NOT IN (');
        expect(filter.toLowerCase()).toContain(SystemUserID.toLowerCase());
        expect(filter.toLowerCase()).toContain(customSysId.toLowerCase());
      }
    });

    it('fails closed when FLS denies reading ApplicationScope, ApplicationID, or UserID on MJ: Conversations', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice', 'alice@example.org');
      for (const deniedField of ['ApplicationScope', 'ApplicationID', 'UserID']) {
        const provider = createInMemoryScopeProvider({
          tables: buildSeedTables(),
          deniedConversationReadFields: [deniedField],
        });
        expect(HasReadableConversationScopeFields(provider, alice)).toBe(false);
        const verdict = await VerifyCollaborationConversationScope(provider, alice, CONV_GLOBAL_ID);
        expect(verdict.Allowed).toBe(false);
        if (!verdict.Allowed) {
          expect(verdict.ReasonCode).toBe('FLS_DENIED');
        }
        const batch = await FilterAccessibleCollaborationConversationIds(provider, alice, [CONV_GLOBAL_ID]);
        expect(batch.Size).toBe(0);
      }
    });
  });

  describe('Sync boundary', () => {
    it('syncs only Global unbound human-owned shared chats and excludes Application, Both, SystemUser-owned, null-scope, and ApplicationID-bound conversations (both via SQL filter and in-memory defense-in-depth)', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');

      // 1. With SQL ExtraFilter active
      const tablesSql = buildSeedTables();
      const capturedConvFilters: string[] = [];
      const providerSql = createInMemoryScopeProvider({
        tables: tablesSql,
        onRunView: (p) => {
          if (p.EntityName === 'MJ: Conversations' && p.ExtraFilter) {
            capturedConvFilters.push(p.ExtraFilter);
          }
        },
      });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const syncSql = await svc.SyncAccount(providerSql, alice, ACCT_ALICE_ID, true);
      expect(syncSql.Success).toBe(true);
      expect(syncSql.SyncedThreads).toBe(1);
      expect(syncSql.SyncedMessages).toBe(1);
      expect(tablesSql['MJ: Inbox Threads']!.map((t) => t.ProviderThreadID)).toEqual([
        CONV_GLOBAL_ID.toLowerCase(),
      ]);
      const syncConvFilters = capturedConvFilters.filter((f) => f.includes('IsArchived = 0'));
      expect(syncConvFilters.length).toBeGreaterThanOrEqual(2);
      for (const f of syncConvFilters) {
        expect(f).toContain("ApplicationScope = 'Global'");
        expect(f).toContain('ApplicationID IS NULL');
        expect(f.toLowerCase()).toContain(SystemUserID.toLowerCase());
      }

      // 2. With SQL ExtraFilter ignored (proving in-memory defense-in-depth!)
      const tablesMem = buildSeedTables();
      const providerMem = createInMemoryScopeProvider({
        tables: tablesMem,
        ignoreConversationSqlFilter: true,
      });
      const syncMem = await svc.SyncAccount(providerMem, alice, ACCT_ALICE_ID, true);
      expect(syncMem.Success).toBe(true);
      expect(syncMem.SyncedThreads).toBe(1);
      expect(syncMem.SyncedMessages).toBe(1);
      expect(tablesMem['MJ: Inbox Threads']!.map((t) => t.ProviderThreadID)).toEqual([
        CONV_GLOBAL_ID.toLowerCase(),
      ]);
      // MJCollaboration is CachePolicy='NoCache': synced DB rows store NULL body and live-hydrate on GetThread
      expect(tablesMem['MJ: Inbox Messages']!.map((m) => m.BodyPlainText)).toEqual([null]);
      const hydratedGlobal = await svc.GetThread(providerMem, alice, String(tablesMem['MJ: Inbox Threads']![0]!.ID));
      expect(hydratedGlobal.Messages.map((m) => m.BodyPlainText)).toEqual(['Hello from Global ad-hoc chat']);
    });

    it('fails closed during SyncAccount when FLS hides ApplicationScope and refuses syncing as SystemUser', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const tables = buildSeedTables();
      const flsProvider = createInMemoryScopeProvider({
        tables,
        deniedConversationReadFields: ['ApplicationScope'],
      });
      const collab = new MJCollaborationInboxProvider();
      const ctx = buildCollabProviderContext(
        flsProvider,
        alice,
        tables['MJ: Inbox Accounts']![0]!,
        tables['MJ: Inbox Channel Types']![0]!,
      );

      await expect(collab.SyncAccount(ctx, true)).rejects.toThrow(/field-level security/i);
      expect(tables['MJ: Inbox Threads']).toHaveLength(0);

      // SystemUser principal must sync 0 threads without ingesting any conversation
      const sysUser = makeUser(SystemUserID, 'System', 'system@example.org');
      const sysTables = buildSeedTables();
      const sysProvider = createInMemoryScopeProvider({ tables: sysTables });
      const sysCtx = buildCollabProviderContext(
        sysProvider,
        sysUser,
        { ...sysTables['MJ: Inbox Accounts']![0]!, OwnerUserID: SystemUserID },
        sysTables['MJ: Inbox Channel Types']![0]!,
      );
      const sysRes = await collab.SyncAccount(sysCtx, true);
      expect(sysRes.SyncedThreads).toBe(0);
      expect(sysRes.SyncedMessages).toBe(0);
      expect(sysTables['MJ: Inbox Threads']).toHaveLength(0);
    });
  });

  describe('Legacy pre-existing thread read-through, list/search, AI drafting, reaction, and dispatch boundaries', () => {

    it('blocks GetThread, ListThreads, Search, DraftReply, and TriageThread on legacy application-scoped and system-owned threads while serving Global threads cleanly', async () => {
      const tables = buildLegacySyncedTables();
      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const bob = makeUser(USER_BOB_ID, 'Bob Example', 'bob@example.org');

      // 1. Legitimate Global thread still loads cleanly
      const globalThread = await svc.GetThread(provider, alice, THR_GLOBAL_ID);
      expect(globalThread.Thread?.ID).toBe(THR_GLOBAL_ID);
      expect(globalThread.Messages).toHaveLength(1);
      expect(globalThread.ErrorCode).toBeUndefined();

      // 2. Legacy Application-scoped thread fails closed with CONVERSATION_SCOPE_RESTRICTED and zero leaked messages
      const appThread = await svc.GetThread(provider, alice, THR_LEGACY_APP_ID);
      expect(appThread.Thread).toBeNull();
      expect(appThread.Messages).toEqual([]);
      expect(appThread.ErrorCode).toBe(INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE);
      expect(appThread.ErrorMessage).toMatch(/owning application/i);

      // 3. Cross-user unauthorized caller gets plain not_found (zero scope/existence oracle!)
      const bobProbe = await svc.GetThread(provider, bob, THR_LEGACY_APP_ID);
      expect(bobProbe.Thread).toBeNull();
      expect(bobProbe.ErrorCode).toBeUndefined();

      // 4. Legacy SystemUser-owned thread also fails closed
      const sysThread = await svc.GetThread(provider, alice, THR_LEGACY_SYS_ID);
      expect(sysThread.Thread).toBeNull();
      expect(sysThread.Messages).toEqual([]);
      expect(sysThread.ErrorCode).toBe(INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE);

      // 5. ListThreads and Search hide both legacy restricted threads and expose only Global
      const listed = await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID });
      expect(listed.Threads.map((t) => t.ID)).toEqual([THR_GLOBAL_ID]);
      expect(listed.TotalCount).toBe(1);

      const searched = await svc.Search(provider, alice, { Query: 'Confidential' });
      expect(searched.Threads).toEqual([]);
      expect(searched.TotalCount).toBe(0);

      // 6. DraftReply and TriageThread (with AI triage enabled!) fail closed with CONVERSATION_SCOPE_RESTRICTED and zero writes (M8, L3)
      tables['MJ: Inbox Governance Policies']![0]!['EnableAITriage'] = true;
      const beforeMsgCount = tables['MJ: Inbox Messages']!.length;
      const draftRes = await svc.DraftReply(provider, alice, {
        ThreadID: THR_LEGACY_APP_ID,
        BodyPlainText: 'Trying to draft into app room',
        PersistDraft: true,
      });
      expect(draftRes.Success).toBe(false);
      expect(draftRes.ErrorCode).toBe(INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE);
      expect(draftRes.ErrorMessage).toMatch(/owning application/i);
      expect(tables['MJ: Inbox Messages']!.length).toBe(beforeMsgCount);

      const triageRes = await svc.TriageThread(provider, alice, THR_LEGACY_APP_ID);
      expect(triageRes.Success).toBe(false);
      expect(triageRes.ErrorCode).toBe(INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE);
      expect(triageRes.ErrorMessage).toMatch(/owning application/i);
      expect(tables['MJ: Inbox Threads']!.find((t) => t.ID === THR_LEGACY_APP_ID)?.TriageSummary).toBeUndefined();
    });

    it('blocks PreviewAudience, SendOrReply, UpdateDraft, SendDraft, ToggleMessageReaction, and direct MJCollaborationInboxProvider calls on legacy application-scoped threads with zero ConversationDetail writes', async () => {
      const tables = buildLegacySyncedTables();
      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const initialDetailsCount = tables['MJ: Conversation Details']!.length;

      // PreviewAudience
      const prev = await svc.PreviewAudience(provider, alice, {
        AccountID: ACCT_ALICE_ID,
        ThreadID: THR_LEGACY_APP_ID,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(prev.Success).toBe(false);
      expect(prev.ErrorMessage).toMatch(/owning application/i);

      // SendOrReply
      const reply = await svc.SendOrReply(provider, alice, {
        AccountID: ACCT_ALICE_ID,
        ThreadID: THR_LEGACY_APP_ID,
        MessageKind: 'Reply',
        Subject: 'Re: Application Embedded Room',
        BodyPlainText: 'Should be blocked',
      });
      expect(reply.Success).toBe(false);
      expect(reply.OutboxState).toBe('None');
      expect(reply.ErrorMessage).toMatch(/owning application/i);

      // UpdateDraft (even body-only edit without Recipients!)
      const updDraft = await svc.UpdateDraft(provider, alice, MSG_LEGACY_APP_DRAFT_ID, {
        BodyPlainText: 'Mutated body',
      });
      expect(updDraft.Success).toBe(false);
      expect(updDraft.ErrorMessage).toMatch(/owning application/i);

      // SendDraft
      const sendDraft = await svc.SendDraft(provider, alice, MSG_LEGACY_APP_DRAFT_ID);
      expect(sendDraft.Success).toBe(false);
      expect(sendDraft.OutboxState).toBe('None');
      expect(sendDraft.ErrorMessage).toMatch(/owning application/i);

      // ToggleMessageReaction
      const reactRes = await svc.ToggleMessageReaction(provider, alice, {
        MessageID: MSG_LEGACY_APP_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(reactRes.Success).toBe(false);
      expect(reactRes.ErrorMessage).toMatch(/owning application/i);
      const legacyMsg = tables['MJ: Inbox Messages']!.find((m) => m.ID === MSG_LEGACY_APP_ID)!;
      expect(legacyMsg.MetadataJSON).toBe('{}');

      // Direct driver calls bypassing InboxService MUST also fail closed!
      const collab = new MJCollaborationInboxProvider();
      const ctx = buildCollabProviderContext(
        provider,
        alice,
        tables['MJ: Inbox Accounts']![0]!,
        tables['MJ: Inbox Channel Types']![0]!,
      );

      const aud = await collab.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: CONV_APP_SCOPED_ID,
        MessageKind: 'Reply',
      });
      expect(aud?.Authoritative).toBe(false);
      expect(aud?.ErrorMessage).toMatch(/owning application/i);

      const valOut = await collab.ValidateOutboundDispatch(ctx, {
        ThreadProviderID: CONV_APP_SCOPED_ID,
        MessageKind: 'Reply',
        Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
      });
      expect(valOut.Valid).toBe(false);
      expect(valOut.ErrorMessage).toMatch(/owning application/i);

      await expect(
        collab.DispatchMessage(ctx, {
          ThreadProviderID: CONV_APP_SCOPED_ID,
          MessageKind: 'Reply',
          Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Bypass attempt',
          BodyPlainText: 'Must fail closed',
        }),
      ).rejects.toThrow(/owning application/i);

      const directAddReact = await collab.AddMessageReaction(ctx, {
        ThreadProviderID: CONV_APP_SCOPED_ID,
        ProviderMessageID: 'cd-app-1',
        Emoji: '👍',
        ChannelType: 'Collaboration',
      });
      expect(directAddReact.Success).toBe(false);

      const directRemReact = await collab.RemoveMessageReaction(ctx, {
        ThreadProviderID: CONV_APP_SCOPED_ID,
        ProviderMessageID: 'cd-app-1',
        Emoji: '👍',
        ChannelType: 'Collaboration',
      });
      expect(directRemReact.Success).toBe(false);

      // Zero writes reached MJ: Conversation Details!
      expect(tables['MJ: Conversation Details']!.length).toBe(initialDetailsCount);
    });

    it('cancels queued outbox replies if a Global conversation transitions to Application scope before dispatch (TOCTOU) and preserves Global compose + reply + reaction', async () => {
      const tables = buildLegacySyncedTables();
      // Enable a 10s undo window so SendOrReply queues a Queued Undo message first
      tables['MJ: Inbox Governance Policies']![0]!.UndoWindowSeconds = 10;
      tables['MJ: Inbox Governance Policies']![0]!.ConfigJSON = JSON.stringify({
        InternalDomains: ['example.org'],
        UndoWindowSeconds: 10,
      });
      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const initialDetailsCount = tables['MJ: Conversation Details']!.length;

      // 1. Preview & queue reply while conversation is still Global
      const globalPreview = await svc.PreviewAudience(provider, alice, {
        AccountID: ACCT_ALICE_ID,
        ThreadID: THR_GLOBAL_ID,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(globalPreview.Success).toBe(true);
      expect(globalPreview.AudienceHash).toBeTruthy();

      // Seed a queued outbox reply row (NoCache forces undoWindowSec=0 for interactive sends) so
      // we can verify TOCTOU scope transition cancellation at FlushDueOutboxMessages dispatch time.
      const queuedMsgId = '99000000-0000-4000-8000-000000007777';
      const queuedMsg: FakeRow = {
        ID: queuedMsgId,
        ThreadID: THR_GLOBAL_ID,
        AccountID: ACCT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderMessageID: 'pending-toctou-scope-1',
        Direction: 'Outbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Collaboration',
        SenderName: 'Alice Example',
        SenderAddress: 'alice@example.org',
        RecipientsJSON: JSON.stringify([{ Name: 'Bob Example', Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
        AudienceHash: globalPreview.AudienceHash!,
        Subject: 'Re: Ad-Hoc Global Team Chat',
        BodyPlainText: null,
        BodyHTML: null,
        CanonicalDigest: null,
        IsDraft: false,
        OutboxState: 'Queued Undo',
        OutboxSendsAt: new Date(Date.now() - 60_000),
        MetadataJSON: JSON.stringify({ boundThreadProviderId: CONV_GLOBAL_ID.toLowerCase() }),
      };
      tables['MJ: Inbox Messages']!.push(queuedMsg);

      // 2. Simulate conversation transitioning to Application scope before outbox flush!
      const globalConv = tables['MJ: Conversations']!.find((c) => c.ID === CONV_GLOBAL_ID)!;
      globalConv.ApplicationScope = 'Application';
      globalConv.ApplicationID = APP_EMBEDDED_ID;

      const flushed = await svc.FlushDueOutboxMessages(provider, alice);
      expect(flushed).toBe(0);
      expect(queuedMsg.OutboxState).toBe('Cancelled');
      expect(tables['MJ: Conversation Details']!.length).toBe(initialDetailsCount);

      // 3. Restore Global scope and verify brand-new compose + reply + reaction succeed cleanly
      globalConv.ApplicationScope = 'Global';
      globalConv.ApplicationID = null;
      tables['MJ: Inbox Governance Policies']![0]!.UndoWindowSeconds = 0;
      tables['MJ: Inbox Governance Policies']![0]!.ConfigJSON = JSON.stringify({
        InternalDomains: ['example.org'],
        UndoWindowSeconds: 0,
      });

      const compose = await svc.SendOrReply(provider, alice, {
        AccountID: ACCT_ALICE_ID,
        MessageKind: 'Original',
        Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
        Subject: 'New Global Chat',
        BodyPlainText: 'Fresh ad-hoc message',
      });
      expect(compose.Success).toBe(true);
      expect(compose.OutboxState).toBe('Sent');
      const createdConv = tables['MJ: Conversations']!.find((c) => c.Name === 'New Global Chat')!;
      expect(createdConv).toBeDefined();
      expect(createdConv.ApplicationScope).toBe('Global');
      expect(createdConv.ApplicationID).toBeNull();

      const globalReact = await svc.ToggleMessageReaction(provider, alice, {
        MessageID: MSG_GLOBAL_ID,
        ReactionType: '🎉',
        Action: 'add',
      });
      expect(globalReact.Success).toBe(true);
      expect(globalReact.Reactions).toHaveLength(1);
    });

    it('fails closed on lookup errors without leaking legacy collaboration threads', async () => {
      const tables = buildLegacySyncedTables();
      const failingProvider = createInMemoryScopeProvider({
        tables,
        failConversationLookup: true,
      });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');

      const threadRes = await svc.GetThread(failingProvider, alice, THR_GLOBAL_ID);
      expect(threadRes.Thread).toBeNull();
      expect(threadRes.Messages).toEqual([]);

      const listed = await svc.ListThreads(failingProvider, alice, { AccountID: ACCT_ALICE_ID });
      expect(listed.Threads).toEqual([]);
    });
  });

  describe('Round 1 defensive hardening regressions (H1-H4, M1-M8)', () => {
    it('H1 & H2: fails closed on GetThread, LoadAccessibleThread, ListThreads, Search, and GetViewCounts when channel type or driver is unresolved', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

      // Case A: Blank ChannelTypeID on account
      {
        const tables = buildLegacySyncedTables();
        tables['MJ: Inbox Accounts']![0]!['ChannelTypeID'] = '';
        const provider = createInMemoryScopeProvider({ tables });
        expect((await svc.GetThread(provider, alice, THR_GLOBAL_ID)).Thread).toBeNull();
        expect(await svc.LoadAccessibleThread(provider, alice, THR_GLOBAL_ID)).toBeNull();
        expect((await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID })).Threads).toEqual([]);
        expect((await svc.Search(provider, alice, { Query: 'Global' })).Threads).toEqual([]);
        expect((await svc.GetViewCounts(provider, alice, { AccountID: ACCT_ALICE_ID })).Inbox).toBe(0);
      }

      // Case B: Channel type row missing (empty successful query)
      {
        const tables = buildLegacySyncedTables();
        tables['MJ: Inbox Channel Types'] = [];
        const provider = createInMemoryScopeProvider({ tables });
        expect((await svc.GetThread(provider, alice, THR_GLOBAL_ID)).Thread).toBeNull();
        expect((await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID })).Threads).toEqual([]);
        expect((await svc.Search(provider, alice, { Query: 'Global' })).Threads).toEqual([]);
        expect((await svc.GetViewCounts(provider, alice, { AccountID: ACCT_ALICE_ID })).Inbox).toBe(0);
      }

      // Case C: Unregistered DriverClass on channel type
      {
        const tables = buildLegacySyncedTables();
        tables['MJ: Inbox Channel Types']![0]!['DriverClass'] = 'NonExistentDriverClass';
        const provider = createInMemoryScopeProvider({ tables });
        expect((await svc.GetThread(provider, alice, THR_GLOBAL_ID)).Thread).toBeNull();
        expect((await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID })).Threads).toEqual([]);
        expect((await svc.Search(provider, alice, { Query: 'Global' })).Threads).toEqual([]);
        expect((await svc.GetViewCounts(provider, alice, { AccountID: ACCT_ALICE_ID })).Inbox).toBe(0);
      }
    });

    it('H3: UpdateDraft rejects body-only and recipient edits when backing thread verification fails (lookup error, missing conversation, FLS denied, malformed scope) without mutating the draft', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

      const scenarios: Array<{ label: string; setup: () => { tables: Record<string, FakeRow[]>; provider: IMetadataProvider } }> = [
        {
          label: 'lookup_failed',
          setup: () => {
            const tables = buildLegacySyncedTables();
            return { tables, provider: createInMemoryScopeProvider({ tables, failConversationLookup: true }) };
          },
        },
        {
          label: 'missing_conversation',
          setup: () => {
            const tables = buildLegacySyncedTables();
            tables['MJ: Conversations'] = tables['MJ: Conversations']!.filter((c) => c.ID !== CONV_APP_SCOPED_ID);
            return { tables, provider: createInMemoryScopeProvider({ tables }) };
          },
        },
        {
          label: 'fls_denied',
          setup: () => {
            const tables = buildLegacySyncedTables();
            return { tables, provider: createInMemoryScopeProvider({ tables, deniedConversationReadFields: ['ApplicationID'] }) };
          },
        },
        {
          label: 'malformed_scope',
          setup: () => {
            const tables = buildLegacySyncedTables();
            const conv = tables['MJ: Conversations']!.find((c) => c.ID === CONV_APP_SCOPED_ID)!;
            conv.ApplicationScope = 'UnknownScope';
            return { tables, provider: createInMemoryScopeProvider({ tables }) };
          },
        },
      ];

      for (const scenario of scenarios) {
        const { tables, provider } = scenario.setup();
        const draftBefore = tables['MJ: Inbox Messages']!.find((m) => m.ID === MSG_LEGACY_APP_DRAFT_ID)!;
        const originalBody = draftBefore.BodyPlainText;
        const res = await svc.UpdateDraft(provider, alice, MSG_LEGACY_APP_DRAFT_ID, {
          BodyPlainText: `Tampered in ${scenario.label}`,
        });
        expect(res.Success, `UpdateDraft must fail for ${scenario.label}`).toBe(false);
        expect(tables['MJ: Inbox Messages']!.find((m) => m.ID === MSG_LEGACY_APP_DRAFT_ID)!.BodyPlainText).toBe(
          originalBody,
        );
      }
    });

    it('H4: SyncAccount uses BypassCache: true and blocks persistence when conversation scope changes mid-sync or inside a write transaction', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const driver = new MJCollaborationInboxProvider();

      // 1. Mid-sync scope transition (Global during discovery -> Application before persistence)
      const tables = buildSeedTables();
      let detailQuerySeen = false;
      const bypassFlags: boolean[] = [];
      const baseProvider = createInMemoryScopeProvider({
        tables,
        onRunView: (params) => {
          if (params.EntityName === 'MJ: Conversations') {
            bypassFlags.push(Boolean(params.BypassCache));
          }
          if (params.EntityName === 'MJ: Conversation Details') {
            detailQuerySeen = true;
            // Flip Global conversation to Application right before pre-persistence revalidation!
            const conv = tables['MJ: Conversations']!.find((c) => c.ID === CONV_GLOBAL_ID)!;
            conv.ApplicationScope = 'Application';
            conv.ApplicationID = APP_EMBEDDED_ID;
          }
        },
      });
      const ctx: InboxChannelProviderContext = {
        Provider: baseProvider,
        Principal: { UserID: USER_ALICE_ID, ContextUser: alice, IsSystem: false },
        Account: tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
        ChannelType: tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
        HmacSecret: TEST_HMAC_SECRET,
        InternalDomains: ['example.org'],
      };

      const res = await driver.SyncAccount(ctx, true);
      expect(detailQuerySeen).toBe(true);
      expect(bypassFlags.length).toBeGreaterThan(0);
      expect(bypassFlags.every((f) => f === true)).toBe(true);
      expect(res.SyncedThreads).toBe(0);
      expect(res.SyncedMessages).toBe(0);
      expect(tables['MJ: Inbox Threads']).toHaveLength(0);
      expect(tables['MJ: Inbox Messages']).toHaveLength(0);

      // 2. Transactional post-save rollback when scope flips right after message save before commit
      const txTables = buildSeedTables();
      const txBase = createInMemoryScopeProvider({ tables: txTables }) as unknown as Record<string, unknown>;
      let snapshot: Record<string, FakeRow[]> | null = null;
      let rolledBack = false;
      let detailSaved = false;
      const origGetEntity = txBase['GetEntityObject'] as (name: string, u?: UserInfo) => Promise<FakeRow>;
      txBase['SupportsEntityTransactions'] = true;
      const commitTx = async () => {
        snapshot = null;
      };
      const rollbackTx = async () => {
        rolledBack = true;
        if (snapshot) {
          txTables['MJ: Inbox Threads'] = snapshot['MJ: Inbox Threads'] ?? [];
          txTables['MJ: Inbox Messages'] = snapshot['MJ: Inbox Messages'] ?? [];
          snapshot = null;
        }
      };
      txBase['BeginEntityTransaction'] = async () => {
        snapshot = {
          'MJ: Inbox Threads': (txTables['MJ: Inbox Threads'] ?? []).map((r) => ({ ...r })),
          'MJ: Inbox Messages': (txTables['MJ: Inbox Messages'] ?? []).map((r) => ({ ...r })),
        };
        return { Commit: commitTx, Rollback: rollbackTx };
      };
      txBase['CommitEntityTransaction'] = commitTx;
      txBase['RollbackEntityTransaction'] = rollbackTx;
      txBase['GetEntityObject'] = async (name: string, u?: UserInfo) => {
        const obj = await origGetEntity(name, u);
        if (name === 'MJ: Inbox Messages') {
          const origSave = obj.Save!;
          obj.Save = async () => {
            const ok = await origSave();
            detailSaved = true;
            // Flip scope between Save() and transaction commit!
            const conv = txTables['MJ: Conversations']!.find((c) => c.ID === CONV_GLOBAL_ID)!;
            conv.ApplicationScope = 'Application';
            conv.ApplicationID = APP_EMBEDDED_ID;
            return ok;
          };
        }
        return obj;
      };
      const txCtx: InboxChannelProviderContext = {
        ...ctx,
        Provider: txBase as unknown as IMetadataProvider,
        Account: txTables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
      };
      const txRes = await driver.SyncAccount(txCtx, true);
      expect(detailSaved).toBe(true);
      expect(rolledBack).toBe(true);
      expect(txRes.SyncedMessages).toBe(0);
      expect(txTables['MJ: Inbox Threads']).toHaveLength(0);
      expect(txTables['MJ: Inbox Messages']).toHaveLength(0);
    });

    it('M1: preserves consistent multi-page pagination totals across pages, avoids empty leading pages, and maintains GetViewCounts parity', async () => {
      const tables = buildLegacySyncedTables();
      // Add a 2nd eligible Global conversation + thread and ensure the 2 restricted rows sort BEFORE the 2 Global rows
      const convGlobal2Id = 'e1000000-0000-4000-8000-000000000099';
      const thrGlobal2Id = 'f1000000-0000-4000-8000-000000000099';
      const msgGlobal2Id = 'a1000000-0000-4000-8000-000000000099';
      tables['MJ: Conversations']!.push({
        ID: convGlobal2Id,
        UserID: USER_ALICE_ID,
        ApplicationScope: 'Global',
        ApplicationID: null,
        Name: 'Second Global Chat',
        IsArchived: false,
      });
      tables['MJ: Inbox Threads']!.push({
        ID: thrGlobal2Id,
        AccountID: ACCT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderThreadID: convGlobal2Id,
        Subject: 'Second Global Chat',
        Snippet: 'Second eligible thread',
        Status: 'Open',
        DeletionState: 'Active',
        IsRead: false,
        NeedsReply: true,
        IsStarred: true,
        LastMessageAt: new Date('2026-12-28T09:00:00.000Z'),
        MessageCount: 1,
      });
      tables['MJ: Inbox Messages']!.push({
        ID: msgGlobal2Id,
        ThreadID: thrGlobal2Id,
        AccountID: ACCT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderMessageID: 'cd-global-2',
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Collaboration',
        SenderName: 'Bob Example',
        SenderAddress: 'bob@example.org',
        Subject: 'Second Global Chat',
        BodyPlainText: 'Second eligible body',
        RecipientsJSON: JSON.stringify([{ Name: 'Alice', Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
        IsDraft: false,
        OutboxState: 'None',
        SentAt: new Date('2026-12-28T09:00:00.000Z'),
        ReceivedAt: new Date('2026-12-28T09:00:00.000Z'),
        MetadataJSON: '{}',
      });
      // Give the 2 restricted legacy threads NEWER LastMessageAt so naive post-pagination filtering would yield 0 rows on page 1!
      for (const t of tables['MJ: Inbox Threads']!) {
        if (t.ID === THR_LEGACY_APP_ID) {
          t.LastMessageAt = new Date('2026-12-28T14:00:00.000Z');
          t.NeedsReply = true;
          t.IsStarred = true;
        } else if (t.ID === THR_LEGACY_SYS_ID) {
          t.LastMessageAt = new Date('2026-12-28T13:00:00.000Z');
          t.NeedsReply = true;
          t.IsStarred = true;
        } else if (t.ID === THR_GLOBAL_ID) {
          t.LastMessageAt = new Date('2026-12-28T10:00:00.000Z');
          t.NeedsReply = false;
          t.IsStarred = false;
        }
      }

      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');

      // Page 1 (Limit: 2): must return BOTH eligible Global threads immediately (NOT empty!) with TotalCount: 2
      const page1 = await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID, Limit: 2, StartRow: 0, IncludeViewCounts: true });
      expect(page1.Threads.map((t) => t.ID)).toEqual([THR_GLOBAL_ID, thrGlobal2Id]);
      expect(page1.TotalCount).toBe(2);

      // Page 2 (Limit: 2, StartRow: 2): must report the SAME consistent TotalCount: 2 (NOT 4!)
      const page2 = await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID, Limit: 2, StartRow: 2 });
      expect(page2.Threads).toEqual([]);
      expect(page2.TotalCount).toBe(2);

      // GetViewCounts parity: Inbox = 2, NeedsReply = 1, Starred = 1 (both restricted threads excluded!)
      const counts = await svc.GetViewCounts(provider, alice, { AccountID: ACCT_ALICE_ID });
      expect(counts.Inbox).toBe(2);
      expect(counts.NeedsReply).toBe(1);
      expect(counts.Starred).toBe(1);
      expect(page1.ViewCounts?.Inbox).toBe(2);

      // R2-M1: Failed owned-account discovery fails closed consistently across ListThreads, Search, and GetViewCounts
      const failingAcctBase = createInMemoryScopeProvider({ tables }) as unknown as Record<string, unknown>;
      const origRv = failingAcctBase['RunView'] as (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult<FakeRow>>;
      failingAcctBase['RunView'] = async (p: RunViewParams, u?: UserInfo) => {
        if (p.EntityName === 'MJ: Inbox Accounts' && p.ExtraFilter?.includes('OwnerUserID')) {
          return { Success: false, Results: [], ErrorMessage: 'simulated account discovery failure' };
        }
        return origRv(p, u);
      };
      const failingAcctProvider = failingAcctBase as unknown as IMetadataProvider;
      const failList = await svc.ListThreads(failingAcctProvider, alice, { Limit: 2, StartRow: 0, IncludeViewCounts: true });
      expect(failList.Threads).toEqual([]);
      expect(failList.TotalCount).toBe(0);
      expect(failList.ViewCounts?.Inbox).toBe(0);
      const failSearch = await svc.Search(failingAcctProvider, alice, { Query: 'Global' });
      expect(failSearch.Threads).toEqual([]);
      expect(failSearch.TotalCount).toBe(0);
    });

    it('M2: handles local-thr-* compose placeholders consistently across draft save, edit, preview, send, reconciliation, and subsequent reads while rejecting draft reactions', async () => {
      expect(NormalizeCollaborationConversationTarget(null)).toEqual({ Kind: 'new_compose' });
      expect(NormalizeCollaborationConversationTarget('')).toEqual({ Kind: 'new_compose' });
      expect(NormalizeCollaborationConversationTarget('local-thr-abc123')).toEqual({ Kind: 'new_compose' });
      expect(NormalizeCollaborationConversationTarget(CONV_GLOBAL_ID)).toEqual({ Kind: 'persisted', ConversationId: CONV_GLOBAL_ID });
      expect(NormalizeCollaborationConversationTarget('not-a-uuid').Kind).toBe('invalid');

      const tables = buildSeedTables();
      // Enable undo window so brand-new compose creates an unreconciled local-thr-* thread first
      tables['MJ: Inbox Governance Policies']![0]!['UndoWindowSeconds'] = 60;
      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');

      // 1. Seed an unreconciled local-thr-* compose draft (NoCache disallows persisted draft bodies & undo grace)
      const localThreadId = '77000000-0000-4000-8000-000000008881';
      const localDraftId = '88000000-0000-4000-8000-000000008882';
      const localThread: FakeRow = {
        ID: localThreadId,
        AccountID: ACCT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderThreadID: 'local-thr-m2-draft',
        Subject: 'Local Draft Lifecycle',
        Status: 'Open',
        DeletionState: 'Active',
        IsExternalAudience: false,
        MessageCount: 1,
      };
      tables['MJ: Inbox Threads']!.push(localThread);
      tables['MJ: Inbox Messages']!.push({
        ID: localDraftId,
        ThreadID: localThreadId,
        AccountID: ACCT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderMessageID: 'local-msg-m2-draft',
        Direction: 'Outbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Collaboration',
        SenderName: 'Alice Example',
        SenderAddress: 'alice@example.org',
        RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Name: 'Bob Example', Role: 'To', IsExternal: false }]),
        Subject: 'Local Draft Lifecycle',
        BodyPlainText: null,
        BodyHTML: null,
        CanonicalDigest: null,
        IsDraft: true,
        OutboxState: 'None',
        MetadataJSON: '{}',
      });
      const queuedRes = { ThreadID: localThreadId, MessageID: localDraftId };
      expect(String(localThread.ProviderThreadID)).toMatch(/^local-thr-/);

      // 2. Edit the unreconciled draft metadata (UpdateDraft — metadata-only under NoCache)
      const upd = await svc.UpdateDraft(provider, alice, queuedRes.MessageID!, {
        Subject: 'Local Draft Lifecycle',
        Recipients: [{ Address: 'bob@example.org', Name: 'Bob Example', Role: 'To' }],
      });
      expect(upd.Success).toBe(true);

      // 3. PreviewAudience on local-thr-* draft succeeds
      const prev = await svc.PreviewAudience(provider, alice, {
        AccountID: ACCT_ALICE_ID,
        ThreadID: queuedRes.ThreadID!,
        DraftMessageID: queuedRes.MessageID!,
        MessageKind: 'Original',
        Recipients: [{ Address: 'bob@example.org', Name: 'Bob Example', Role: 'To' }],
      });
      expect(prev.Success).toBe(true);
      expect(prev.AudienceHash).toBeTruthy();

      // 4. Direct driver reaction on local-thr-* fails cleanly without hitting DB
      const driver = new MJCollaborationInboxProvider();
      const directCtx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: { UserID: USER_ALICE_ID, ContextUser: alice, IsSystem: false },
        Account: tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
        ChannelType: tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
        HmacSecret: TEST_HMAC_SECRET,
        InternalDomains: ['example.org'],
      };
      const localReact = await driver.AddMessageReaction(directCtx, {
        ThreadProviderID: String(localThread.ProviderThreadID),
        ProviderMessageID: 'm-1',
        Emoji: '👍',
        ChannelType: 'Collaboration',
      });
      expect(localReact.Success).toBe(false);
      expect(localReact.ErrorMessage).toMatch(/persisted/i);

      // 5. SendDraft dispatches with transient body, creates a Global unbound conversation, and reconciles ProviderThreadID
      tables['MJ: Inbox Governance Policies']![0]!['UndoWindowSeconds'] = 0;
      const sent = await svc.SendDraft(provider, alice, queuedRes.MessageID!, {
        BodyPlainText: 'Updated draft text',
        ExpectedAudienceHash: prev.AudienceHash!,
        ExternalAcknowledged: prev.HasExternalRecipient,
      });
      expect(sent.Success).toBe(true);
      expect(sent.OutboxState).toBe('Sent');
      const draftRes = queuedRes;
      const createdConv = tables['MJ: Conversations']!.find((c) => c.Name === 'Local Draft Lifecycle')!;
      expect(createdConv).toBeDefined();
      expect(createdConv.ApplicationScope).toBe('Global');
      expect(createdConv.ApplicationID).toBeNull();

      // 6. Verify ProviderThreadID reconciled to the newly created Global conversation UUID and subsequent reads succeed (R2-L1)
      const reconciledThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === draftRes.ThreadID)!;
      expect(UUIDsEqual(String(reconciledThread.ProviderThreadID), createdConv.ID)).toBe(true);
      const readAfter = await svc.GetThread(provider, alice, draftRes.ThreadID!);
      expect(readAfter.Thread).not.toBeNull();
      const listAfter = await svc.ListThreads(provider, alice, { AccountID: ACCT_ALICE_ID });
      expect(listAfter.Threads.some((t) => t.ID === draftRes.ThreadID)).toBe(true);
    });

    it('M3: treats unavailable MJ: Conversations metadata as unreadable (fail closed) even on null-masked projections', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const tables = buildSeedTables();
      const base = createInMemoryScopeProvider({ tables }) as unknown as Record<string, unknown>;

      // Missing EntityByName result (metadata unavailable) AND incomplete metadata object lacking FieldLevelSecurityApplies (R2-M2)
      const noMetaProvider = {
        ...base,
        EntityByName: () => undefined,
      } as unknown as IMetadataProvider;
      expect(HasReadableConversationScopeFields(noMetaProvider, alice)).toBe(false);

      const incompleteMetaProvider = {
        ...base,
        EntityByName: () => ({ ID: 'conv-id', Name: 'MJ: Conversations' }),
      } as unknown as IMetadataProvider;
      expect(HasReadableConversationScopeFields(incompleteMetaProvider, alice)).toBe(false);
      const verdict = await VerifyCollaborationConversationScope(noMetaProvider, alice, CONV_GLOBAL_ID);
      expect(verdict.Allowed).toBe(false);
      if (!verdict.Allowed) {
        expect(verdict.ReasonCode).toBe('FLS_DENIED');
      }

      // Null-masked FLS projection: ApplicationID denied but provider returns ApplicationID: null
      const maskedProvider = createInMemoryScopeProvider({
        tables,
        deniedConversationReadFields: ['ApplicationID'],
      });
      const maskedVerdict = await VerifyCollaborationConversationScope(maskedProvider, alice, CONV_GLOBAL_ID);
      expect(maskedVerdict.Allowed).toBe(false);
      if (!maskedVerdict.Allowed) {
        expect(maskedVerdict.ReasonCode).toBe('FLS_DENIED');
      }
    });

    it('M4: fails closed when WellKnownUserSource.GetSystemUser rejects or returns null on a live DatabaseProviderBase', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const tables = buildSeedTables();
      const provider = createInMemoryScopeProvider({ tables });

      // 1. Null on lightweight mock provider still preserves canonical SystemUserID fallback
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValueOnce(null);
      const mockRes = await ResolveKnownSystemUserIds(provider);
      expect(mockRes.Ok).toBe(true);
      if (mockRes.Ok) {
        expect(mockRes.SystemUserIds.Has(SystemUserID)).toBe(true);
      }

      // 2. Null on a DatabaseProviderBase instance fails closed
      const fakeDbProvider = Object.create(DatabaseProviderBase.prototype) as IMetadataProvider;
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValueOnce(null);
      const dbNullRes = await ResolveKnownSystemUserIds(fakeDbProvider);
      expect(dbNullRes.Ok).toBe(false);

      // 3. Rejected promise fails closed across VerifyCollaborationConversationScope
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockRejectedValueOnce(new Error('DB pool exhausted'));
      const rejVerdict = await VerifyCollaborationConversationScope(provider, alice, CONV_GLOBAL_ID);
      expect(rejVerdict.Allowed).toBe(false);
      if (!rejVerdict.Allowed) {
        expect(rejVerdict.ReasonCode).toBe('IDENTITY_RESOLUTION_FAILED');
        expect(rejVerdict.ErrorMessage).not.toContain('DB pool exhausted');
      }
    });

    it('M5 & M6: never sends non-UUID IDs to database queries, verifies returned row ID matches requested UUID, and chunks batches >200 cleanly', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const queries: RunViewParams[] = [];
      const tables = buildSeedTables();
      const provider = createInMemoryScopeProvider({
        tables,
        onRunView: (p) => queries.push(p),
      });

      // Non-UUID never hits DB in single or batch helpers
      const badSingle = await VerifyCollaborationConversationScope(provider, alice, 'not-a-uuid');
      expect(badSingle.Allowed).toBe(false);
      if (!badSingle.Allowed) {
        expect(badSingle.ReasonCode).toBe('INVALID_CONVERSATION_ID');
      }
      const badBatch = await VerifyCollaborationConversationScopeBatch(provider, alice, ['not-a-uuid', 'conv-legacy-1']);
      expect(badBatch.Ok).toBe(true);
      if (badBatch.Ok) {
        expect(badBatch.AllowedIds.Size).toBe(0);
      }
      expect(queries).toHaveLength(0);

      // Returned row ID mismatch rejected fail-closed
      const mismatchProvider = {
        ...provider,
        RunView: async () => ({
          Success: true,
          Results: [{ ID: CONV_GLOBAL_ID, UserID: USER_ALICE_ID, ApplicationScope: 'Global', ApplicationID: null }],
        }),
      } as unknown as IMetadataProvider;
      const requestedOtherUuid = 'e9999999-0000-4000-8000-000000000999';
      const mismatchVerdict = await VerifyCollaborationConversationScope(mismatchProvider, alice, requestedOtherUuid);
      expect(mismatchVerdict.Allowed).toBe(false);
      if (!mismatchVerdict.Allowed) {
        expect(mismatchVerdict.ReasonCode).toBe('NOT_FOUND');
      }

      // 401 distinct valid UUIDs split into chunks of 200, 200, 1
      const batchQueries: number[] = [];
      const bigBatchProvider = {
        ...provider,
        RunView: async (p: RunViewParams) => {
          const matches = (p.ExtraFilter ?? '').match(/[0-9a-f-]{36}/gi) ?? [];
          batchQueries.push(matches.length);
          return { Success: true, Results: [] };
        },
      } as unknown as IMetadataProvider;
      const ids401 = Array.from({ length: 401 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
      const batchRes = await VerifyCollaborationConversationScopeBatch(bigBatchProvider, alice, ids401);
      expect(batchRes.Ok).toBe(true);
      expect(batchQueries).toEqual([200, 200, 1]);
      expect(BuildChunkedSqlNotInClauses('ID', ids401)).toHaveLength(3);
    });

    it('M7: SyncAccount throws instead of treating failed intermediate queries as empty results', async () => {
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');
      const driver = new MJCollaborationInboxProvider();

      for (const failEntity of ['MJ: Resource Permissions', 'MJ: Inbox Messages'] as const) {
        const tables = buildSeedTables();
        const base = createInMemoryScopeProvider({ tables }) as unknown as Record<string, unknown>;
        const origRunView = base['RunView'] as (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult<FakeRow>>;
        base['RunView'] = async (p: RunViewParams, u?: UserInfo) => {
          if (p.EntityName === failEntity) {
            return { Success: false, Results: [], ErrorMessage: 'simulated transient DB timeout' };
          }
          return origRunView(p, u);
        };
        const ctx: InboxChannelProviderContext = {
          Provider: base as unknown as IMetadataProvider,
          Principal: { UserID: USER_ALICE_ID, ContextUser: alice, IsSystem: false },
          Account: tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
          ChannelType: tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
          HmacSecret: TEST_HMAC_SECRET,
          InternalDomains: ['example.org'],
        };
        await expect(driver.SyncAccount(ctx, true)).rejects.toThrow(/Failed to/i);
      }
    });

    it('M8: enforces agent binding authorization BEFORE revealing CONVERSATION_SCOPE_RESTRICTED, propagates consistent ErrorCode, and keeps raw DB diagnostics out of caller errors', async () => {
      const tables = buildLegacySyncedTables();
      // Attach a connected account ID so agent binding gate applies to ACCT_ALICE_ID
      const ucaId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
      const agentId = '99999999-1111-4111-8111-111111111111';
      tables['MJ: Inbox Accounts']![0]!['UserConnectedAccountID'] = ucaId;
      tables['MJ: User Connected Accounts'] = [
        { ID: ucaId, UserID: USER_ALICE_ID, Label: 'Alice Connected', Status: 'Connected' },
      ];
      tables['MJ: AI Agent User Connected Accounts'] = []; // Unbound!

      const provider = createInMemoryScopeProvider({ tables });
      const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const alice = makeUser(USER_ALICE_ID, 'Alice Example', 'alice@example.org');

      // Unbound agent probing an Application-scoped thread MUST get AGENT_NOT_BOUND (never CONVERSATION_SCOPE_RESTRICTED!)
      const agentGet = await svc.GetThread(provider, alice, THR_LEGACY_APP_ID, agentId);
      expect(agentGet.Thread).toBeNull();
      expect(agentGet.ErrorCode).toBe('AGENT_NOT_BOUND');
      expect(agentGet.BindingDenial).toBeDefined();

      const agentDraft = await svc.DraftReply(provider, alice, {
        ThreadID: THR_LEGACY_APP_ID,
        BodyPlainText: 'Agent probe',
        TrustedAgentID: agentId,
      });
      expect(agentDraft.Success).toBe(false);
      expect(agentDraft.ErrorCode).toBe('AGENT_NOT_BOUND');

      const agentTriage = await svc.TriageThread(provider, alice, THR_LEGACY_APP_ID, agentId);
      expect(agentTriage.Success).toBe(false);
      expect(agentTriage.ErrorCode).toBe('AGENT_NOT_BOUND');

      // Service-level reaction removal on legacy app-scoped thread also fails closed with CONVERSATION_SCOPE_RESTRICTED
      const reactRemove = await svc.ToggleMessageReaction(provider, alice, {
        MessageID: MSG_LEGACY_APP_ID,
        ReactionType: '👍',
        Action: 'remove',
      });
      expect(reactRemove.Success).toBe(false);
      expect(reactRemove.ErrorCode).toBe(INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE);

      // Raw DB error details never leak in caller-facing error message
      const rawErrProvider = {
        ...provider,
        RunView: async () => ({ Success: false, Results: [], ErrorMessage: 'SQLSTATE 42P01 secret_internal_table_xyz' }),
      } as unknown as IMetadataProvider;
      const errVerdict = await VerifyCollaborationConversationScope(rawErrProvider, alice, CONV_GLOBAL_ID);
      expect(errVerdict.Allowed).toBe(false);
      if (!errVerdict.Allowed) {
        expect(errVerdict.ErrorMessage).not.toContain('secret_internal_table_xyz');
        expect(errVerdict.ErrorMessage).not.toContain('SQLSTATE');
      }
    });
  });
});
