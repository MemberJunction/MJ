import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import {
  ProviderBase,
  UserInfo,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
} from '@memberjunction/core';
import { BUILT_IN_CONVERSATION_TYPE_IDS } from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { MJ_MOCK_COMM_DIR_ENV } from '@memberjunction/communication-engine';
import {
  ComputeAudienceHash,
  InboxReplyToThreadServerOperation,
  InboxService,
  LoadInboxServer,
  MJCollaborationInboxProvider,
  TeamsDelegatedChatInboxProvider,
} from '../index.js';

LoadInboxServer();

const TEST_SECRET = 'teams-reply-audience-hash-regression-hmac-secret';
const USER_ID = '32000000-0000-4000-8000-000000000001';
const CH_TEAMS_ID = '42000000-0000-4000-8000-000000000001';
const CH_OUTLOOK_ID = '42000000-0000-4000-8000-000000000002';
const CH_LOCAL_ID = '42000000-0000-4000-8000-000000000003';
const CH_GMAIL_ID = '42000000-0000-4000-8000-000000000004';
const ACCOUNT_TEAMS_ID = '52000000-0000-4000-8000-000000000001';
const ACCOUNT_OUTLOOK_ID = '52000000-0000-4000-8000-000000000002';
const ACCOUNT_LOCAL_ID = '52000000-0000-4000-8000-000000000003';
const ACCOUNT_GMAIL_ID = '52000000-0000-4000-8000-000000000004';
const POLICY_ORG_ID = '62000000-0000-4000-8000-000000000001';

interface TestRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  GetAll?: () => Record<string, unknown>;
}

function getTableRows(tables: Record<string, TestRow[]>, entityName: string): TestRow[] {
  const rows = tables[entityName];
  if (!rows) {
    throw new Error(`Expected test table '${entityName}' to be initialized.`);
  }
  return rows;
}

function getFirstTableRow(tables: Record<string, TestRow[]>, entityName: string): TestRow {
  const row = getTableRows(tables, entityName)[0];
  if (!row) {
    throw new Error(`Expected test table '${entityName}' to have at least one row.`);
  }
  return row;
}

function makeUser(email = 'alex@northstar.example', name = 'Alex Morgan'): UserInfo {
  return new UserInfo(undefined, {
    ID: USER_ID,
    Name: name,
    Email: email,
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
  });
}

function makePolicyRow(overrides: Record<string, unknown> = {}): TestRow {
  return {
    ID: POLICY_ORG_ID,
    ScopeLevel: 'Organization',
    TargetDepartmentKey: null,
    TargetRoleID: null,
    TargetUserID: null,
    AllowInternalAutoSend: false,
    AllowExternalAutoSend: false,
    RequireApprovalForExternal: true,
    AllowAgentDrafting: true,
    EnableAITriage: true,
    UndoWindowSeconds: 0,
    MaxAutoSendsPerHour: 10,
    BodyRetentionDays: 90,
    AllowedChannelTypeIDsJSON: null,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    ConfigJSON: JSON.stringify({ InternalDomains: [] }),
    IsActive: true,
    Priority: 100,
    ...overrides,
  };
}

function matchesSimpleFilter(
  row: TestRow,
  filter: string,
  caseSensitive: boolean = false,
): boolean {
  let trimmed = filter.trim();
  if (!trimmed) return true;
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    // Only strip outer parens if they wrap the entire expression cleanly.
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length - 1; i++) {
      if (trimmed[i] === '(') depth++;
      else if (trimmed[i] === ')') depth--;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return true;
  // Split top-level OR before AND
  const splitTopLevel = (expr: string, keyword: 'OR' | 'AND'): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let inQuote = false;
    let last = 0;
    const upper = expr.toUpperCase();
    const token = ` ${keyword} `;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === "'") inQuote = !inQuote;
      else if (!inQuote && ch === '(') depth++;
      else if (!inQuote && ch === ')') depth--;
      else if (!inQuote && depth === 0 && upper.startsWith(token, i)) {
        parts.push(expr.slice(last, i));
        i += token.length - 1;
        last = i + 1;
      }
    }
    parts.push(expr.slice(last));
    return parts;
  };
  const orParts = splitTopLevel(trimmed, 'OR');
  if (orParts.length > 1) {
    return orParts.some((part) => matchesSimpleFilter(row, part, caseSensitive));
  }
  const andParts = splitTopLevel(trimmed, 'AND');
  if (andParts.length > 1) {
    return andParts.every((part) => matchesSimpleFilter(row, part, caseSensitive));
  }
  const c = trimmed;
  const lowerEqStr = /^LOWER\((\w+)\)\s*=\s*'((?:''|[^'])*)'$/i.exec(c);
  if (lowerEqStr) {
    const field = lowerEqStr[1]!;
    const expected = lowerEqStr[2]!.replace(/''/g, "'").toLowerCase();
    return String(row[field] ?? '').toLowerCase() === expected;
  }
  const eqStr = /^(\w+)\s*=\s*'((?:''|[^'])*)'$/i.exec(c);
  if (eqStr) {
    const field = eqStr[1]!;
    const expected = eqStr[2]!.replace(/''/g, "'");
    const actual = String(row[field] ?? '');
    const csField = caseSensitive && (field.toLowerCase() === 'resourcerecordid' || field.toLowerCase() === 'email');
    return csField ? actual === expected : actual.toLowerCase() === expected.toLowerCase();
  }
  const eqNum = /^(\w+)\s*=\s*(\d+)$/i.exec(c);
  if (eqNum) {
    const field = eqNum[1]!;
    const rawVal = row[field];
    const numeric = typeof rawVal === 'boolean' ? (rawVal ? 1 : 0) : Number(rawVal);
    return numeric === Number(eqNum[2]);
  }
  const inStr = /^(\w+)\s+IN\s*\(([^)]+)\)$/i.exec(c);
  if (inStr) {
    const field = inStr[1]!;
    const rawVals = inStr[2]!
      .split(',')
      .map((s) => s.trim().replace(/^'|'$/g, ''));
    const actual = String(row[field] ?? '');
    const csField = caseSensitive && (field.toLowerCase() === 'resourcerecordid' || field.toLowerCase() === 'email');
    return csField
      ? rawVals.includes(actual)
      : rawVals.map((v) => v.toLowerCase()).includes(actual.toLowerCase());
  }
  return true;
}

function sortRows(rows: TestRow[], orderBy?: string): TestRow[] {
  if (!orderBy?.trim()) return rows;
  const parts = orderBy.split(',').map((p) => p.trim()).filter(Boolean);
  return [...rows].sort((a, b) => {
    for (const part of parts) {
      const tokens = part.split(/\s+/);
      const rawField = tokens[0];
      const dirRaw = tokens[tokens.length - 1];
      if (!rawField) continue;
      const field = rawField.startsWith('COALESCE(') ? 'ReceivedAt' : rawField;
      const dir = dirRaw?.toUpperCase() === 'DESC' ? -1 : 1;
      const av = a[field] ?? a['SentAt'] ?? a['__mj_CreatedAt'];
      const bv = b[field] ?? b['SentAt'] ?? b['__mj_CreatedAt'];
      const aTime = av instanceof Date ? av.getTime() : typeof av === 'string' && !Number.isNaN(Date.parse(av)) ? Date.parse(av) : av;
      const bTime = bv instanceof Date ? bv.getTime() : typeof bv === 'string' && !Number.isNaN(Date.parse(bv)) ? Date.parse(bv) : bv;
      if (aTime === bTime) continue;
      if (aTime === undefined || aTime === null) return 1;
      if (bTime === undefined || bTime === null) return -1;
      return aTime < bTime ? -dir : dir;
    }
    return 0;
  });
}

interface TestProviderOptions {
  /** Optional simulated entity-level UserViewMaxRows limit per EntityName (for pagination tests). */
  EntityMaxRows?: Record<string, number>;
  /** Optional entity names for which TotalRowCount is omitted to simulate providers without counts (R5-H7). */
  OmitTotalRowCount?: ReadonlyArray<string>;
  /** Optional override for TotalRowCount per RunView call (R5-H7 / R5-M9). */
  OverrideTotalRowCount?: (entityName: string, callIndex: number, actualTotal: number) => number | undefined;
  /** Optional CS_AS case-sensitive string filtering simulation (R5-M2). */
  CaseSensitiveFilter?: boolean;
  /** Optional hook invoked when GetEntityObject is called (R5-H6 concurrency tests). */
  OnGetEntityObject?: (entityName: string) => void;
  /** Optional hook invoked inside Save() right after storing the row (R5-H6 transactional rollback). */
  OnAfterSave?: (entityName: string, row: TestRow) => void;
  /** Simulate SupportsEntityTransactions with full table snapshot/rollback on throw (R5-H6). */
  SimulateTransaction?: boolean;
  /** Optional hook to observe batched RunViews calls. */
  OnRunViews?: (paramsList: ReadonlyArray<RunViewParams>) => void;
}

function createTestProvider(
  tables: Record<string, TestRow[]>,
  options?: TestProviderOptions,
): IMetadataProvider & Pick<IRunViewProvider, 'RunView' | 'RunViews'> {
  const getTable = (entityName: string): TestRow[] => {
    if (!tables[entityName]) tables[entityName] = [];
    return tables[entityName]!;
  };

  const wrap = (entityName: string, backing: TestRow): TestRow => {
    const obj: TestRow = { ...backing };
    obj.GetAll = () => {
      const copy: Record<string, unknown> = { ...obj };
      delete copy['Save'];
      delete copy['Delete'];
      delete copy['GetAll'];
      return copy;
    };
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      if (!obj.__mj_CreatedAt) obj.__mj_CreatedAt = new Date();
      obj.__mj_UpdatedAt = new Date();
      const idx = table.findIndex((r) => UUIDsEqual(r.ID, obj.ID));
      const stored: TestRow = { ...obj };
      delete stored.Save;
      delete stored.Delete;
      delete stored.GetAll;
      if (idx >= 0) {
        table[idx] = stored;
      } else {
        table.push(stored);
      }
      options?.OnAfterSave?.(entityName, stored);
      return true;
    };
    obj.Delete = async () => {
      const table = getTable(entityName);
      const idx = table.findIndex((r) => UUIDsEqual(r.ID, obj.ID));
      if (idx >= 0) table.splice(idx, 1);
      return true;
    };
    return obj;
  };

  const runViewCallCountByEntity = new Map<string, number>();
  const executeRunView = async (params: RunViewParams) => {
    const entityName = params.EntityName ?? '';
    const callIdx = runViewCallCountByEntity.get(entityName) ?? 0;
    runViewCallCountByEntity.set(entityName, callIdx + 1);
    let rows = getTable(entityName).filter((row) =>
      matchesSimpleFilter(
        row,
        typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '',
        Boolean(options?.CaseSensitiveFilter),
      ),
    );
    rows = sortRows(rows, typeof params.OrderBy === 'string' ? params.OrderBy : undefined);
    const actualTotal = rows.length;
    const hasPositiveMaxRows = typeof params.MaxRows === 'number' && params.MaxRows > 0;
    // Match production GenericDatabaseProvider.ts: StartRow is ONLY applied when MaxRows > 0.
    const startRow =
      hasPositiveMaxRows && typeof params.StartRow === 'number' && params.StartRow > 0
        ? params.StartRow
        : 0;
    const entityLimit = options?.EntityMaxRows?.[entityName];
    const effectiveMaxRows =
      hasPositiveMaxRows && typeof entityLimit === 'number' && entityLimit > 0
        ? Math.min(params.MaxRows!, entityLimit)
        : hasPositiveMaxRows
          ? params.MaxRows!
          : typeof entityLimit === 'number' && entityLimit > 0
            ? entityLimit
            : undefined;
    if (startRow > 0) {
      rows = rows.slice(startRow);
    }
    if (effectiveMaxRows !== undefined) {
      rows = rows.slice(0, effectiveMaxRows);
    }
    const results =
      params.ResultType === 'entity_object'
        ? rows.map((r) => wrap(entityName, r))
        : rows.map((r) => ({ ...r }));
    const omitTotal = Boolean(options?.OmitTotalRowCount?.includes(entityName));
    const overriddenTotal = options?.OverrideTotalRowCount
      ? options.OverrideTotalRowCount(entityName, callIdx, actualTotal)
      : omitTotal
        ? undefined
        : actualTotal;
    return {
      Success: true,
      Results: results,
      RowCount: results.length,
      ...(overriddenTotal !== undefined ? { TotalRowCount: overriddenTotal } : {}),
      ErrorMessage: '',
      UserViewRunID: '',
      ExecutionTime: 0,
    };
  };

  const providerDouble = Object.create(ProviderBase.prototype) as ProviderBase &
    Pick<IMetadataProvider, 'Entities' | 'EntityByName' | 'GetEntityObject'> &
    Pick<IRunViewProvider, 'RunView' | 'RunViews'> & {
      SupportsEntityTransactions?: boolean;
      BeginEntityTransaction?: () => Promise<{ Commit: () => Promise<void>; Rollback: () => Promise<void> }>;
      CommitEntityTransaction?: () => Promise<void>;
      RollbackEntityTransaction?: () => Promise<void>;
    };
  Object.defineProperty(providerDouble, 'Entities', { value: [], writable: true });
  providerDouble.EntityByName = (name: string) =>
    name.trim().toLowerCase() === 'mj: conversations'
      ? ({ ID: '00000000-0000-4000-8000-00000000c001', Name: 'MJ: Conversations', FieldLevelSecurityApplies: false, EffectiveReadFieldSecurityApplies: false } as unknown as ReturnType<IMetadataProvider['EntityByName']>)
      : undefined;
  providerDouble.RunView = executeRunView as IRunViewProvider['RunView'];
  providerDouble.RunViews = (async (paramsList: RunViewParams[]) => {
    options?.OnRunViews?.(paramsList);
    return Promise.all(paramsList.map((p) => executeRunView(p)));
  }) as IRunViewProvider['RunViews'];
  providerDouble.GetEntityObject = (async (entityName: string) => {
    options?.OnGetEntityObject?.(entityName);
    return wrap(entityName, { ID: randomUUID() });
  }) as IMetadataProvider['GetEntityObject'];
  if (options?.SimulateTransaction) {
    let txSnapshot: Record<string, TestRow[]> | null = null;
    const commitTx = async () => {
      txSnapshot = null;
    };
    const rollbackTx = async () => {
      if (txSnapshot) {
        for (const key of Object.keys(tables)) {
          delete tables[key];
        }
        for (const [k, rows] of Object.entries(txSnapshot)) {
          tables[k] = rows;
        }
        txSnapshot = null;
      }
    };
    Object.defineProperty(providerDouble, 'SupportsEntityTransactions', {
      value: true,
      configurable: true,
    });
    providerDouble.BeginEntityTransaction = async () => {
      txSnapshot = {};
      for (const [k, rows] of Object.entries(tables)) {
        txSnapshot[k] = rows.map((r) => ({ ...r }));
      }
      return { Commit: commitTx, Rollback: rollbackTx };
    };
    providerDouble.CommitEntityTransaction = commitTx;
    providerDouble.RollbackEntityTransaction = rollbackTx;
  }
  return providerDouble;
}

describe('Teams, Slack, and Email AudienceHash parity across GetThread, PreviewAudience, SendOrReply, SendDraft, and Dispatch', () => {
  const origFetch = globalThis.fetch;
  const origMockDir = process.env[MJ_MOCK_COMM_DIR_ENV];
  const tempDirs: string[] = [];

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origMockDir === undefined) {
      delete process.env[MJ_MOCK_COMM_DIR_ENV];
    } else {
      process.env[MJ_MOCK_COMM_DIR_ENV] = origMockDir;
    }
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  interface MockGraphTeamsMember {
    displayName?: string;
    email?: string;
    userId?: string;
    tenantId?: string;
  }

  function stubTeamsSendFetch(
    getMembersForChat?: (
      chatId: string,
      url: string,
    ) => { value: MockGraphTeamsMember[]; '@odata.nextLink'?: string } | Response,
  ): {
    fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
    postedBodies: Array<{ url: string; method: string; body: string }>;
  } {
    vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
      .mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: 'uca-teams-1',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

    const postedBodies: Array<{ url: string; method: string; body: string }> = [];
    const fetchSpy = vi.fn<typeof fetch>(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST' && /\/me\/chats\/[^/]+\/messages$/.test(url)) {
        postedBodies.push({
          url,
          method,
          body: typeof init?.body === 'string' ? init.body : '',
        });
        return new Response(JSON.stringify({ id: `teams-sent-${postedBodies.length}` }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const membersMatch = /\/me\/chats\/([^/]+)\/members(?:\?.*)?$/.exec(url);
      if (method === 'GET' && membersMatch) {
        const chatId = decodeURIComponent(membersMatch[1]!);
        const payload = getMembersForChat ? getMembersForChat(chatId, url) : { value: [] };
        if (payload instanceof Response) {
          return payload;
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: { message: `Unexpected ${method} ${url}` } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchSpy;
    return { fetchSpy, postedBodies };
  }

  it('reproduces and fixes the exact Teams 1:1 DM cross-domain AudienceHash dispatch mismatch (empty org InternalDomains, UndoWindowSeconds=0)', async () => {
    const chatId = '19:dm-crossdomain@unq.gbl.spaces';
    let liveMembers: MockGraphTeamsMember[] = [
      { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'u-alex', tenantId: 'tenant-1' },
      { displayName: 'Jordan Lee', email: 'jordan@memberjunction.com', userId: 'u-jordan', tenantId: 'tenant-1' },
    ];
    const { postedBodies } = stubTeamsSendFetch(() => ({ value: liveMembers }));
    const threadId = '72000000-0000-4000-8000-000000000011';

    // Same M365 tenant colleague whose email domain differs from account domain ('memberjunction.com' vs 'northstar.example'):
    // SyncAccount stored IsExternal=false (same tenant), while TeamsDelegatedChatInboxProvider.ResolveReplyAudience
    // evaluates effectiveInternalDomains=['northstar.example'] and marks IsExternal=true.
    // Previously, SendOrReply hashed with :1 while claimAndDispatchMessageInner skipped ResolveReplyAudience and
    // verified against :0, triggering "Dispatch blocked: AudienceHash missing or does not match current recipients."
    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex — Teams',
          AddressOrHandle: 'alex@northstar.example',
          UserConnectedAccountID: 'uca-teams-1',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `teams-${chatId}`,
          Subject: 'Jordan Lee',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000011',
          ThreadID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: `teams-${chatId}-1001`,
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Teams',
          SenderName: 'Jordan Lee',
          SenderAddress: 'jordan@memberjunction.com',
          RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
          Subject: 'Jordan Lee',
          BodyPlainText: 'Quick sync on the release?',
          ReceivedAt: new Date('2026-12-28T16:00:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:00:00Z'),
          IsDraft: false,
          OutboxState: 'None',
          MetadataJSON: JSON.stringify({
            teamsChatId: chatId,
            teamsMessageId: '1001',
            chatType: 'oneOnOne',
            chatParticipants: [
              { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false, TenantID: 'tenant-1' },
              { Name: 'Jordan Lee', Address: 'jordan@memberjunction.com', IsSelf: false, IsExternal: false, TenantID: 'tenant-1' },
            ],
          }),
        },
      ],
      'MJ: Inbox Entity Links': [],
    };

    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const detail = await svc.GetThread(provider, user, threadId);
    const preview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });

    expect(preview.Success).toBe(true);
    expect(preview.AudienceHash).toBeTruthy();
    expect(detail.AudienceHash).toBe(preview.AudienceHash);
    expect(preview.HasExternalRecipient).toBe(true);

    // Reply with empty Recipients (chat composer payload) + matching AudienceHash dispatches immediately!
    const sendRes = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Jordan Lee',
      BodyPlainText: 'Sounds good, jumping on now.',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(sendRes.Success).toBe(true);
    expect(sendRes.OutboxState).toBe('Sent');
    expect(postedBodies).toHaveLength(1);

    // With RequireExternalSendConfirm enabled, unacknowledged send MUST still be blocked fail-closed!
    getFirstTableRow(tables, 'MJ: Inbox Governance Policies').ConfigJSON = JSON.stringify({
      InternalDomains: [],
      RequireExternalSendConfirm: true,
    });
    const blockedUnacked = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Jordan Lee',
      BodyPlainText: 'Unacknowledged external reply',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(blockedUnacked.Success).toBe(false);
    expect(blockedUnacked.ErrorMessage).toMatch(/ExternalAcknowledged/i);
    expect(blockedUnacked.AudienceHash).toBe(detail.AudienceHash);

    // R3-H1: If an external guest joins Teams live Graph membership AFTER preview, SendOrReply
    // MUST detect the live roster change via Graph /members and reject the stale AudienceHash!
    liveMembers = [
      ...liveMembers,
      { displayName: 'New Guest', email: 'guest@outside.io', userId: 'u-guest', tenantId: 'tenant-ext' },
    ];
    const blockedDrift = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Jordan Lee',
      BodyPlainText: 'Must not silently deliver to newly added guest',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(blockedDrift.Success).toBe(false);
    expect(blockedDrift.ErrorMessage).toMatch(/TOCTOU|Audience changed/i);
    expect(postedBodies).toHaveLength(1);

    // R3-H4: GetThread MUST return AudienceHash=null when persisted message history is stale relative to live Graph!
    const driftedDetail = await svc.GetThread(provider, user, threadId);
    expect(driftedDetail.AudienceHash).toBeNull();
  });

  it('keeps Teams 1:1 DM internal same-domain replies deterministic even after 6 prior outbound replies without chatParticipants', async () => {
    const threadId = '72000000-0000-4000-8000-000000000012';
    const chatId = '19:dm-internal@unq.gbl.spaces';
    const { postedBodies } = stubTeamsSendFetch(() => ({
      value: [
        { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'u-alex' },
        { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'u-sam' },
      ],
    }));

    const messages: TestRow[] = [
      {
        ID: '82000000-0000-4000-8000-000000000020',
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-1000`,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Teams',
        SenderName: 'Sam Patel',
        SenderAddress: 'sam@northstar.example',
        RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
        Subject: 'Sam Patel',
        BodyPlainText: 'Morning!',
        ReceivedAt: new Date('2026-12-28T15:00:00Z'),
        __mj_CreatedAt: new Date('2026-12-28T15:00:00Z'),
        IsDraft: false,
        OutboxState: 'None',
        MetadataJSON: JSON.stringify({
          teamsChatId: chatId,
          teamsMessageId: '1000',
          chatParticipants: [
            { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
            { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
          ],
        }),
      },
    ];
    // Add 6 newer outbound replies without chatParticipants (previously broke MaxRows: 5 lookup)
    for (let i = 1; i <= 6; i++) {
      messages.push({
        ID: `82000000-0000-4000-8000-00000000002${i}`,
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-out-${i}`,
        Direction: 'Outbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Teams',
        SenderName: 'Alex Morgan',
        SenderAddress: 'alex@northstar.example',
        RecipientsJSON: JSON.stringify([{ Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }]),
        Subject: 'Sam Patel',
        BodyPlainText: `Follow up #${i}`,
        ReceivedAt: new Date(`2026-12-28T15:0${i}:00Z`),
        __mj_CreatedAt: new Date(`2026-12-28T15:0${i}:00Z`),
        IsDraft: false,
        OutboxState: 'Sent',
        MetadataJSON: JSON.stringify({ boundThreadProviderId: `teams-${chatId}` }),
      });
    }

    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex — Teams',
          AddressOrHandle: 'alex@northstar.example',
          UserConnectedAccountID: 'uca-teams-1',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `teams-${chatId}`,
          Subject: 'Sam Patel',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: messages.length,
        },
      ],
      'MJ: Inbox Messages': messages,
      'MJ: Inbox Entity Links': [],
    };

    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const detail = await svc.GetThread(provider, user, threadId);
    const preview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(preview.Success).toBe(true);
    expect(preview.HasExternalRecipient).toBe(false);
    expect(detail.AudienceHash).toBe(preview.AudienceHash);

    const res = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Sam Patel',
      BodyPlainText: 'Reply #7 after 6 prior sends!',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(res.Success).toBe(true);
    expect(res.OutboxState).toBe('Sent');
    expect(postedBodies).toHaveLength(1);
  });

  it('handles Teams group chat with mixed email, Entra UUID-only internal member, external guest, SendDraft, and teams-chat synthetic IDs', async () => {
    const threadId = '72000000-0000-4000-8000-000000000013';
    const draftId = '82000000-0000-4000-8000-000000000099';
    const chatId = '19:group-chat-xyz@thread.v2';
    const uuidMember = '00000000-0000-4000-8000-00000000a001';
    const { postedBodies } = stubTeamsSendFetch((_cid, url) => {
      if (url.includes('skiptoken=page2')) {
        return {
          value: [
            { displayName: 'Astrid Lindqvist', userId: uuidMember, tenantId: 'tenant-1' },
            { displayName: 'Vendor Guest', email: 'guest@partner.io', userId: 'u-guest', tenantId: 'tenant-ext' },
          ],
        };
      }
      // Exercise Graph @odata.nextLink pagination across multiple member pages (R3-H1)!
      return {
        value: [
          { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'u-alex', tenantId: 'tenant-1' },
          { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'u-sam', tenantId: 'tenant-1' },
        ],
        '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/chats/${encodeURIComponent(chatId)}/members?skiptoken=page2`,
      };
    });

    // Synthetic teams-chat: fallback containing @thread.v2 must NEVER be misclassified as an external email domain.
    const teamsDriver = new TeamsDelegatedChatInboxProvider();
    const syntheticAud = teamsDriver.ResolveReplyAudience(
      [{ Name: 'Teams Chat', Address: `teams-chat:${chatId}`, Role: 'To', IsExternal: false }],
      TEST_SECRET,
      ['northstar.example'],
    );
    expect(syntheticAud.HasExternalRecipient).toBe(false);

    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [
        makePolicyRow({
          UndoWindowSeconds: 0,
          ConfigJSON: JSON.stringify({ InternalDomains: ['northstar.example'], RequireExternalSendConfirm: true }),
        }),
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex — Teams',
          AddressOrHandle: 'alex@northstar.example',
          UserConnectedAccountID: 'uca-teams-1',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `teams-${chatId}`,
          Subject: 'Partner Launch Group',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: true,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000030',
          ThreadID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: `teams-${chatId}-2001`,
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Teams',
          SenderName: 'Sam Patel',
          SenderAddress: 'sam@northstar.example',
          RecipientsJSON: JSON.stringify([]),
          Subject: 'Partner Launch Group',
          BodyPlainText: 'Welcome everyone!',
          ReceivedAt: new Date('2026-12-28T16:10:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:10:00Z'),
          IsDraft: false,
          OutboxState: 'None',
          MetadataJSON: JSON.stringify({
            teamsChatId: chatId,
            teamsMessageId: '2001',
            chatType: 'group',
            chatParticipants: [
              { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
              { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
              { Name: 'Astrid Lindqvist', Address: '', ExternalUserID: uuidMember, IsSelf: false, IsExternal: false },
              { Name: 'Vendor Guest', Address: 'guest@partner.io', IsSelf: false, IsExternal: true },
            ],
          }),
        },
        {
          ID: draftId,
          ThreadID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: 'draft-teams-group-1',
          Direction: 'Outbound',
          MessageKind: 'Reply',
          SourceChannelKind: 'Teams',
          SenderName: 'Alex Morgan',
          SenderAddress: 'alex@northstar.example',
          RecipientsJSON: JSON.stringify([]),
          Subject: 'Partner Launch Group',
          BodyPlainText: 'Draft reply for group chat',
          ReceivedAt: new Date('2026-12-28T16:11:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:11:00Z'),
          IsDraft: true,
          OutboxState: 'None',
          MetadataJSON: JSON.stringify({}),
        },
      ],
      'MJ: Inbox Entity Links': [],
    };

    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const detail = await svc.GetThread(provider, user, threadId);
    // PreviewAudience must accept BOTH empty Recipients AND legacy UI blank-address placeholders / raw UUIDs!
    const previewEmpty = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    const previewWithUiPlaceholder = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [
        { Name: 'Astrid Lindqvist', Address: '', IsExternal: false },
        { Name: 'Astrid UUID', Address: uuidMember, IsExternal: false },
      ],
    });
    expect(previewEmpty.Success).toBe(true);
    expect(previewWithUiPlaceholder.Success).toBe(true);
    expect(previewEmpty.HasExternalRecipient).toBe(true);
    expect(previewEmpty.AudienceHash).toBe(detail.AudienceHash);
    expect(previewWithUiPlaceholder.AudienceHash).toBe(detail.AudienceHash);
    expect(previewEmpty.Recipients.map((r) => r.Address).sort()).toEqual([
      uuidMember,
      'guest@partner.io',
      'sam@northstar.example',
    ]);

    // SendOrReply with matching hash + ack succeeds
    const replyRes = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Partner Launch Group',
      BodyPlainText: 'Confirmed with partner!',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(replyRes.Success).toBe(true);
    expect(replyRes.OutboxState).toBe('Sent');

    // M3: UpdateDraft with empty Recipients OR CC-roled recipients returns the EXACT same AudienceHash as GetThread/SendDraft!
    const updEmpty = await svc.UpdateDraft(provider, user, draftId, {
      Recipients: [],
      BodyPlainText: 'Updated draft with empty chat recipients',
    });
    expect(updEmpty.Success).toBe(true);
    expect(updEmpty.AudienceHash).toBe(detail.AudienceHash);

    const updWithCc = await svc.UpdateDraft(provider, user, draftId, {
      Recipients: [{ Name: 'Vendor Guest', Address: 'guest@partner.io', Role: 'CC', IsExternal: true }],
      BodyPlainText: 'Updated draft with CC role overridden to live Teams roster',
    });
    expect(updWithCc.Success).toBe(true);
    expect(updWithCc.AudienceHash).toBe(detail.AudienceHash);

    // SendDraft on the Teams group chat (with UUID member & empty Recipients) also succeeds!
    const draftRes = await svc.SendDraft(provider, user, draftId, {
      Recipients: [],
      BodyPlainText: 'Edited draft sent to Teams group chat',
      ExpectedAudienceHash: updWithCc.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(draftRes.Success).toBe(true);
    expect(draftRes.OutboxState).toBe('Sent');
    expect(postedBodies).toHaveLength(2);
  });

  it('enforces consistent AudienceHash & true TOCTOU detection on Slack channel replies with empty org InternalDomains', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-slack-audhash-'));
    tempDirs.push(tmpDir);
    process.env[MJ_MOCK_COMM_DIR_ENV] = tmpDir;

    const mailbox = 'alex@meridian.example';
    const mailboxPath = path.join(tmpDir, `${mailbox}.json`);
    const channelId = 'C-ENG-LAUNCH';
    const seedState = {
      Version: 1,
      Mailbox: mailbox,
      Messages: [],
      Events: [],
      SlackChannels: [
        {
          ID: channelId,
          Name: 'eng-launch',
          Kind: 'Channel',
          Participants: [
            { Email: mailbox, Name: 'Alex Morgan', Handle: 'alex' },
            { Email: 'bob@meridian.example', Name: 'Bob Chen', Handle: 'bob' },
          ],
        },
      ],
      SlackMessages: [
        {
          ID: 'sm-1',
          ChannelID: channelId,
          Ts: '1700000001.000100',
          SenderEmail: 'bob@meridian.example',
          SenderName: 'Bob Chen',
          SenderHandle: 'bob',
          Body: 'Ready to ship?',
          CreatedAt: '2026-12-28T16:00:00Z',
          IsRead: false,
        },
      ],
      TeamsChats: [],
      TeamsMessages: [],
    };
    fs.writeFileSync(mailboxPath, JSON.stringify(seedState, null, 2), 'utf8');

    const threadId = '72000000-0000-4000-8000-000000000014';
    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [
        makePolicyRow({
          UndoWindowSeconds: 0,
          ConfigJSON: JSON.stringify({ InternalDomains: [], RequireExternalSendConfirm: true }),
        }),
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_LOCAL_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex Multi-Source',
          AddressOrHandle: mailbox,
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_LOCAL_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `slack-${channelId}`,
          Subject: '#eng-launch',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000040',
          ThreadID: threadId,
          AccountID: ACCOUNT_LOCAL_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: 'slack-sm-1',
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Slack',
          SenderName: 'Bob Chen',
          SenderAddress: 'bob@meridian.example',
          RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: mailbox, Role: 'To', IsExternal: false }]),
          Subject: '#eng-launch',
          BodyPlainText: 'Ready to ship?',
          ReceivedAt: new Date('2026-12-28T16:00:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:00:00Z'),
          IsDraft: false,
          OutboxState: 'None',
        },
      ],
      'MJ: Inbox Entity Links': [],
    };

    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser(mailbox);

    // 1. Internal-only Slack channel with empty org InternalDomains uses account domain ('meridian.example') consistently
    const detail = await svc.GetThread(provider, user, threadId);
    const preview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_LOCAL_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(preview.Success).toBe(true);
    expect(preview.HasExternalRecipient).toBe(false);
    expect(detail.AudienceHash).toBe(preview.AudienceHash);

    const internalReply = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: '#eng-launch',
      BodyPlainText: 'Yes, shipping now!',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(internalReply.Success).toBe(true);
    expect(internalReply.OutboxState).toBe('Sent');

    // 2. True TOCTOU race: external vendor joins the Slack channel after GetThread!
    seedState.SlackChannels[0]!.Participants.push({
      Email: 'vendor@outside.io',
      Name: 'External Vendor',
      Handle: 'vendor',
    });
    fs.writeFileSync(mailboxPath, JSON.stringify(seedState, null, 2), 'utf8');

    // Sending with the stale AudienceHash MUST be rejected with TOCTOU error AND return the fresh AudienceHash!
    const staleSend = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: '#eng-launch',
      BodyPlainText: 'Confidential roadmap note',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(staleSend.Success).toBe(false);
    expect(staleSend.ErrorMessage).toMatch(/TOCTOU|Audience changed/i);
    expect(staleSend.AudienceHash).toBeTruthy();
    expect(staleSend.AudienceHash).not.toBe(detail.AudienceHash);

    // Client refreshes PreviewAudience with Recipients: [] -> gets live [bob, vendor] + HasExternalRecipient: true
    const refreshedPreview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_LOCAL_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(refreshedPreview.Success).toBe(true);
    expect(refreshedPreview.HasExternalRecipient).toBe(true);
    expect(refreshedPreview.AudienceHash).toBe(staleSend.AudienceHash);

    // Retrying with the fresh AudienceHash + ExternalAcknowledged: true succeeds!
    const confirmedSend = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: '#eng-launch',
      BodyPlainText: 'Public launch note',
      ExpectedAudienceHash: refreshedPreview.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(confirmedSend.Success).toBe(true);
    expect(confirmedSend.OutboxState).toBe('Sent');

    // M4: Saved Slack draft with stale stored RecipientsJSON succeeds on SendDraft (without passing Recipients) once caller supplies fresh preview hash!
    const slackDraftId = '82000000-0000-4000-8000-000000000049';
    getTableRows(tables, 'MJ: Inbox Messages').push({
      ID: slackDraftId,
      ThreadID: threadId,
      AccountID: ACCOUNT_LOCAL_ID,
      OwnerUserID: USER_ID,
      ProviderMessageID: 'draft-slack-m4',
      Direction: 'Outbound',
      MessageKind: 'Reply',
      SourceChannelKind: 'Slack',
      SenderName: 'Alex Morgan',
      SenderAddress: mailbox,
      // Stale roster from before vendor@outside.io joined:
      RecipientsJSON: JSON.stringify([{ Name: 'Bob Chen', Address: 'bob@meridian.example', Role: 'To', IsExternal: false }]),
      Subject: '#eng-launch',
      BodyPlainText: 'Saved Slack draft',
      ReceivedAt: new Date('2026-12-28T16:05:00Z'),
      __mj_CreatedAt: new Date('2026-12-28T16:05:00Z'),
      IsDraft: true,
      OutboxState: 'None',
      MetadataJSON: JSON.stringify({}),
    });
    const slackDraftSend = await svc.SendDraft(provider, user, slackDraftId, {
      ExpectedAudienceHash: refreshedPreview.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(slackDraftSend.Success).toBe(true);
    expect(slackDraftSend.OutboxState).toBe('Sent');
  });

  it('resolves MJCollaboration live conversation audience via batched RunViews even when latest AI Assistant message has empty RecipientsJSON, and preserves explicitly saved recipient additions on SendDraft (M7, R2-M1, R2-L2, R2-L4)', async () => {
    const chCollabId = '42000000-0000-4000-8000-000000000099';
    const acctCollabId = '52000000-0000-4000-8000-000000000099';
    const convId = '79000000-0000-4000-8000-000000000001';
    const threadId = '72000000-0000-4000-8000-000000000099';
    const samId = '32000000-0000-4000-8000-000000000002';
    const noraId = '32000000-0000-4000-8000-000000000003';
    const carolId = '32000000-0000-4000-8000-000000000004';
    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: chCollabId, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: acctCollabId,
          ChannelTypeID: chCollabId,
          OwnerUserID: USER_ID,
          AccountScope: 'Native Virtual',
          DisplayLabel: 'MJ Collaboration',
          AddressOrHandle: 'alex@northstar.example',
          IsActive: true,
        },
      ],
      'MJ: Conversations': [{ ID: convId, UserID: USER_ID, ApplicationScope: 'Global', ApplicationID: null, Name: 'Launch Room', IsArchived: false }],
      'MJ: Resource Permissions': [
        {
          ID: '92000000-0000-4000-8000-000000000001',
          ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
          ResourceRecordID: convId,
          Type: 'User',
          UserID: samId,
          Status: 'Approved',
        },
        {
          ID: '92000000-0000-4000-8000-000000000002',
          ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
          ResourceRecordID: convId,
          Type: 'User',
          UserID: noraId,
          Status: 'Approved',
        },
      ],
      'MJ: Users': [
        { ID: USER_ID, Name: 'Alex Morgan', Email: 'alex@northstar.example', IsActive: true },
        { ID: samId, Name: 'Sam Patel', Email: 'sam@northstar.example', IsActive: true },
        { ID: noraId, Name: 'Nora Lin', Email: 'nora@northstar.example', IsActive: true },
        { ID: carolId, Name: 'Carol Wu', Email: 'carol@northstar.example', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: acctCollabId,
          OwnerUserID: USER_ID,
          ProviderThreadID: convId,
          Subject: 'Launch Room',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000091',
          ThreadID: threadId,
          AccountID: acctCollabId,
          OwnerUserID: USER_ID,
          ProviderMessageID: 'cd-ai-1',
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Collaboration',
          SenderName: 'AI Assistant',
          SenderAddress: '',
          // Deliberately empty to prove live MJ: Conversations + MJ: Resource Permissions lookup is exercised (R2-L4)!
          RecipientsJSON: '[]',
          Subject: 'Launch Room',
          BodyPlainText: 'Summary generated.',
          ReceivedAt: new Date('2026-12-28T16:20:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:20:00Z'),
          IsDraft: false,
          OutboxState: 'None',
        },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-ai-1', ConversationID: convId, Role: 'AI', UserID: null, Message: 'Summary generated.', HiddenToUser: false, Status: 'Complete' },
      ],
      'MJ: Inbox Entity Links': [],
    };
    const batchedRunViews: Array<ReadonlyArray<RunViewParams>> = [];
    const provider = createTestProvider(tables, {
      OnRunViews: (list) => batchedRunViews.push(list),
    });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const detail = await svc.GetThread(provider, user, threadId);
    // R3-H4: Because the AI message has empty RecipientsJSON while live membership has Sam & Nora,
    // GetThread MUST return AudienceHash=null rather than pairing a live hash with empty displayed recipients!
    expect(detail.AudienceHash).toBeNull();

    const preview = await svc.PreviewAudience(provider, user, {
      AccountID: acctCollabId,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(preview.Success).toBe(true);
    expect(preview.Recipients.map((r) => r.Address).sort()).toEqual([
      'nora@northstar.example',
      'sam@northstar.example',
    ]);
    // R2-L2: Conversation + Resource Permissions were batched in a single RunViews call.
    expect(
      batchedRunViews.some(
        (batch) =>
          batch.some((p) => p.EntityName === 'MJ: Conversations') &&
          batch.some((p) => p.EntityName === 'MJ: Resource Permissions'),
      ),
    ).toBe(true);

    // R3-H3: Finite EntityMaxRows=1 on MJ: Resource Permissions MUST paginate completely and still resolve BOTH Sam and Nora!
    const cappedProvider = createTestProvider(tables, {
      EntityMaxRows: { 'MJ: Resource Permissions': 1 },
    });
    const cappedPreview = await svc.PreviewAudience(cappedProvider, user, {
      AccountID: acctCollabId,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(cappedPreview.Success).toBe(true);
    expect(cappedPreview.Recipients.map((r) => r.Address).sort()).toEqual([
      'nora@northstar.example',
      'sam@northstar.example',
    ]);
    expect(cappedPreview.AudienceHash).toBe(preview.AudienceHash);

    // R3-H6: Malformed empty recipient object `{}` MUST fail validation rather than degrading to implicit audience!
    const badObjPreview = await svc.PreviewAudience(provider, user, {
      AccountID: acctCollabId,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [{}],
    });
    expect(badObjPreview.Success).toBe(false);

    // R3-H2: MJCollaboration Forward MUST be rejected cleanly!
    const fwdCollab = await svc.PreviewAudience(provider, user, {
      AccountID: acctCollabId,
      ThreadID: threadId,
      MessageKind: 'Forward',
      Recipients: [{ Name: 'Carol Wu', Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
    });
    expect(fwdCollab.Success).toBe(false);
    expect(fwdCollab.ErrorMessage).toMatch(/does not support forwarding/i);

    // R2-L4: Actually send the implicit reply using preview.AudienceHash and verify persisted MJ: Conversation Details!
    const implicitSend = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Launch Room',
      BodyPlainText: 'Thanks AI, syncing with Sam and Nora now.',
      ExpectedAudienceHash: preview.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(implicitSend.Success).toBe(true);
    expect(implicitSend.OutboxState).toBe('Sent');
    expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'cd-ai-1')).toHaveLength(1);

    // R2-M1 + R3-H2: Owner explicitly adds Carol via UpdateDraft -> if a new external guest is added to
    // MJ: Resource Permissions BEFORE SendDraft, SendDraft MUST reject with TOCTOU mismatch!
    const collabDraftId = '82000000-0000-4000-8000-000000000095';
    getTableRows(tables, 'MJ: Inbox Messages').push({
      ID: collabDraftId,
      ThreadID: threadId,
      AccountID: acctCollabId,
      OwnerUserID: USER_ID,
      ProviderMessageID: 'draft-collab-1',
      Direction: 'Outbound',
      MessageKind: 'Reply',
      SourceChannelKind: 'Collaboration',
      SenderName: 'Alex Morgan',
      SenderAddress: 'alex@northstar.example',
      RecipientsJSON: JSON.stringify([
        { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false },
      ]),
      Subject: 'Launch Room',
      BodyPlainText: 'Draft adding Carol',
      ReceivedAt: new Date('2026-12-28T16:25:00Z'),
      __mj_CreatedAt: new Date('2026-12-28T16:25:00Z'),
      IsDraft: true,
      OutboxState: 'None',
      MetadataJSON: JSON.stringify({}),
    });
    const updatedDraft = await svc.UpdateDraft(provider, user, collabDraftId, {
      Recipients: [
        { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false },
        { Name: 'Nora Lin', Address: 'nora@northstar.example', Role: 'To', IsExternal: false },
        { Name: 'Carol Wu', Address: 'carol@northstar.example', Role: 'To', IsExternal: false },
      ],
    });
    expect(updatedDraft.Success).toBe(true);
    expect(updatedDraft.AudienceHash).toBeTruthy();

    // R3-H2 probe: Add a new external guest to the conversation after UpdateDraft -> SendDraft MUST reject!
    const guestId = randomUUID();
    const guestPermId = randomUUID();
    getTableRows(tables, 'MJ: Users').push({
      ID: guestId,
      Name: 'Guest Reader',
      Email: 'guest@partner.io',
      IsActive: true,
    });
    getTableRows(tables, 'MJ: Resource Permissions').push({
      ID: guestPermId,
      ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
      ResourceRecordID: convId,
      Type: 'User',
      UserID: guestId,
      Status: 'Approved',
    });
    const blockedByNewMember = await svc.SendDraft(provider, user, collabDraftId, {
      ExpectedAudienceHash: updatedDraft.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(blockedByNewMember.Success).toBe(false);
    expect(blockedByNewMember.ErrorMessage).toMatch(/TOCTOU|Audience changed/i);
    expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'cd-ai-1')).toHaveLength(1);

    // Remove the guest again so conversation matches UpdateDraft's hash -> SendDraft omitting options.Recipients
    // MUST preserve Carol and succeed!
    const permsTable = getTableRows(tables, 'MJ: Resource Permissions');
    const guestPermIdx = permsTable.findIndex((p) => UUIDsEqual(p.ID, guestPermId));
    if (guestPermIdx >= 0) permsTable.splice(guestPermIdx, 1);

    const sentExplicitDraft = await svc.SendDraft(provider, user, collabDraftId, {
      ExpectedAudienceHash: updatedDraft.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(sentExplicitDraft.Success).toBe(true);
    expect(sentExplicitDraft.OutboxState).toBe('Sent');
    expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'cd-ai-1')).toHaveLength(2);
    // Carol was granted Approved conversation permission on dispatch!
    expect(
      getTableRows(tables, 'MJ: Resource Permissions').some((p) => UUIDsEqual(String(p.UserID ?? ''), carolId)),
    ).toBe(true);
  });

  it('rejects unsupported delegated Teams Forward, fails closed on unavailable Teams membership, and preserves distinct users sharing a display name (R2-H1, R3-H1, R3-H7)', async () => {
    let membersResponse: { value: MockGraphTeamsMember[] } | Response = { value: [] };
    const { postedBodies } = stubTeamsSendFetch(() => membersResponse);
    const threadId = '72000000-0000-4000-8000-000000000051';
    const chatId = '19:no-forward@thread.v2';
    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex Teams',
          AddressOrHandle: 'alex@northstar.example',
          UserConnectedAccountID: 'uca-teams-1',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `teams-${chatId}`,
          Subject: 'Source Chat',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000051',
          ThreadID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: `teams-${chatId}-m1`,
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Teams',
          SenderName: 'Sam Patel',
          SenderAddress: 'sam@northstar.example',
          RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
          Subject: 'Source Chat',
          BodyPlainText: 'Confidential note',
          ReceivedAt: new Date('2026-12-28T16:00:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:00:00Z'),
          IsDraft: false,
          OutboxState: 'None',
          MetadataJSON: JSON.stringify({}),
        },
      ],
      'MJ: Inbox Entity Links': [],
    };
    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    // R2-H1: Forward is rejected with 0 POST requests
    const previewFwd = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Forward',
      Recipients: [{ Name: 'Other Target', Address: 'other@northstar.example', Role: 'To', IsExternal: false }],
    });
    expect(previewFwd.Success).toBe(false);
    expect(previewFwd.ErrorMessage).toMatch(/does not support forwarding/i);

    const sendFwd = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Forward',
      Recipients: [{ Name: 'Other Target', Address: 'other@northstar.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: Source Chat',
      BodyPlainText: 'Forwarding this',
      ExternalAcknowledged: true,
    });
    expect(sendFwd.Success).toBe(false);
    expect(sendFwd.ErrorMessage).toMatch(/does not support forwarding/i);
    expect(postedBodies).toHaveLength(0);

    // R3-H1: Unavailable / empty Graph roster with no stored participants MUST fail closed (never synthesize teams-chat:)
    const emptyPreview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(emptyPreview.Success).toBe(false);

    // R3-H7: Display-name collision ("Alex Morgan") with distinct email & userId MUST NOT hide the external guest!
    membersResponse = {
      value: [
        { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'u1', tenantId: 't1' },
        { displayName: 'Alex Morgan', email: 'a@guest.test', userId: 'u2', tenantId: 't2' },
        { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'u3', tenantId: 't1' },
      ],
    };
    const collisionPreview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(collisionPreview.Success).toBe(true);
    expect(collisionPreview.HasExternalRecipient).toBe(true);
    expect(collisionPreview.Recipients.map((r) => r.Address).sort()).toEqual([
      'a@guest.test',
      'sam@northstar.example',
    ]);
    expect(postedBodies).toHaveLength(0);
  });

  it('paginates newest-first with explicit positive MaxRows under a simulated finite entity UserViewMaxRows cap to always resolve the latest Teams roster during offline preview (R2-M10, R3-M1)', async () => {
    // Simulate offline Graph during preview so loadLatestChatParticipantsFromStore pagination is exercised!
    const { postedBodies } = stubTeamsSendFetch(() => new Response('Unavailable', { status: 503 }));
    const threadId = '72000000-0000-4000-8000-000000000052';
    const chatId = '19:long-thread-capped@thread.v2';
    const messages: TestRow[] = [
      // Message 1 (oldest): outdated roster [Sam only]
      {
        ID: '82000000-0000-4000-8000-000000000201',
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-m1`,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Teams',
        SenderName: 'Sam Patel',
        SenderAddress: 'sam@northstar.example',
        RecipientsJSON: '[]',
        Subject: 'Long Group Chat',
        BodyPlainText: 'Initial message',
        ReceivedAt: new Date('2026-12-28T10:00:00Z'),
        __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
        IsDraft: false,
        OutboxState: 'None',
        MetadataJSON: JSON.stringify({
          chatParticipants: [
            { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
            { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
          ],
        }),
      },
      // Messages 2..5: older turns without chatParticipants
      ...Array.from({ length: 4 }, (_, i) => ({
        ID: `82000000-0000-4000-8000-00000000020${i + 2}`,
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-m${i + 2}`,
        Direction: 'Outbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Teams',
        SenderName: 'Alex Morgan',
        SenderAddress: 'alex@northstar.example',
        RecipientsJSON: '[]',
        Subject: 'Long Group Chat',
        BodyPlainText: `Older turn ${i + 2}`,
        ReceivedAt: new Date(`2026-12-28T11:0${i}:00Z`),
        __mj_CreatedAt: new Date(`2026-12-28T11:0${i}:00Z`),
        IsDraft: false,
        OutboxState: 'Sent',
        MetadataJSON: JSON.stringify({}),
      })),
      // Message 6: NEWEST roster with external partner guest added! (Beyond ascending UserViewMaxRows=3!)
      {
        ID: '82000000-0000-4000-8000-000000000206',
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-m6`,
        Direction: 'Inbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Teams',
        SenderName: 'Vendor Guest',
        SenderAddress: 'guest@partner.io',
        RecipientsJSON: '[]',
        Subject: 'Long Group Chat',
        BodyPlainText: 'Partner joined the chat!',
        ReceivedAt: new Date('2026-12-28T12:00:00Z'),
        __mj_CreatedAt: new Date('2026-12-28T12:00:00Z'),
        IsDraft: false,
        OutboxState: 'None',
        MetadataJSON: JSON.stringify({
          chatParticipants: [
            { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
            { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
            { Name: 'Vendor Guest', Address: 'guest@partner.io', IsSelf: false, IsExternal: true },
          ],
        }),
      },
      // Messages 7..10: 4 newest outbound replies WITHOUT chatParticipants (exceeding first descending page of 3!)
      ...Array.from({ length: 4 }, (_, i) => ({
        ID: `82000000-0000-4000-8000-00000000020${i + 7}`,
        ThreadID: threadId,
        AccountID: ACCOUNT_TEAMS_ID,
        OwnerUserID: USER_ID,
        ProviderMessageID: `teams-${chatId}-m${i + 7}`,
        Direction: 'Outbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Teams',
        SenderName: 'Alex Morgan',
        SenderAddress: 'alex@northstar.example',
        RecipientsJSON: '[]',
        Subject: 'Long Group Chat',
        BodyPlainText: `Recent reply ${i + 1}`,
        ReceivedAt: new Date(`2026-12-28T13:0${i}:00Z`),
        __mj_CreatedAt: new Date(`2026-12-28T13:0${i}:00Z`),
        IsDraft: false,
        OutboxState: 'Sent',
        MetadataJSON: JSON.stringify({}),
      })),
    ];

    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex Teams',
          AddressOrHandle: 'alex@northstar.example',
          UserConnectedAccountID: 'uca-teams-1',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: `teams-${chatId}`,
          Subject: 'Long Group Chat',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: true,
          MessageCount: messages.length,
        },
      ],
      'MJ: Inbox Messages': messages,
      'MJ: Inbox Entity Links': [],
    };
    // Simulate a strict entity-level UserViewMaxRows=3 cap on MJ: Inbox Messages!
    const provider = createTestProvider(tables, {
      EntityMaxRows: { 'MJ: Inbox Messages': 3 },
    });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const preview = await svc.PreviewAudience(provider, user, {
      AccountID: ACCOUNT_TEAMS_ID,
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(preview.Success).toBe(true);
    expect(preview.HasExternalRecipient).toBe(true);
    expect(preview.Recipients.map((r) => r.Address).sort()).toEqual([
      'guest@partner.io',
      'sam@northstar.example',
    ]);

    // Queue/dispatch MUST fail closed while Graph is unavailable (503) — never dispatching from cached DB roster!
    const blockedOffline = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Long Group Chat',
      BodyPlainText: 'Must fail closed when Graph membership is unavailable',
      ExpectedAudienceHash: preview.AudienceHash!,
      ExternalAcknowledged: true,
    });
    expect(blockedOffline.Success).toBe(false);
    expect(postedBodies).toHaveLength(0);
  });

  it('sends legacy persisted same-domain email drafts cleanly on both OutlookGraph and GmailOAuth (including omitted options.Recipients) and rejects empty Recipients: [] redirection (R2-H2, R3-M3, R3-H6)', async () => {
    const scenarios = [
      {
        label: 'OutlookGraph',
        channelId: CH_OUTLOOK_ID,
        driverClass: 'OutlookGraph',
        accountId: ACCOUNT_OUTLOOK_ID,
        threadId: '72000000-0000-4000-8000-000000000061',
        draftId: '82000000-0000-4000-8000-000000000061',
        providerThreadId: 'outlook-legacy-1',
      },
      {
        label: 'GmailOAuth',
        channelId: CH_GMAIL_ID,
        driverClass: 'GmailOAuth',
        accountId: ACCOUNT_GMAIL_ID,
        threadId: '72000000-0000-4000-8000-000000000062',
        draftId: '82000000-0000-4000-8000-000000000062',
        providerThreadId: 'gmail-legacy-1',
      },
    ] as const;

    for (const s of scenarios) {
      const tables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
        'MJ: Inbox Channel Types': [
          { ID: s.channelId, Name: s.label, DriverClass: s.driverClass, CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: s.accountId,
            ChannelTypeID: s.channelId,
            OwnerUserID: USER_ID,
            AccountScope: 'Personal',
            DisplayLabel: `Alex ${s.label}`,
            AddressOrHandle: 'alex@northstar.example',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: s.threadId,
            AccountID: s.accountId,
            OwnerUserID: USER_ID,
            ProviderThreadID: s.providerThreadId,
            Subject: 'Legacy Draft Thread',
            Status: 'Open',
            DeletionState: 'Active',
            IsExternalAudience: false,
            MessageCount: 2,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: `${s.draftId.slice(0, -1)}0`,
            ThreadID: s.threadId,
            AccountID: s.accountId,
            OwnerUserID: USER_ID,
            ProviderMessageID: `${s.providerThreadId}-m1`,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'Email',
            SenderName: 'Sam Patel',
            SenderAddress: 'sam@northstar.example',
            RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
            Subject: 'Legacy Draft Thread',
            BodyPlainText: 'Hi Alex',
            ReceivedAt: new Date('2026-12-28T15:00:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T15:00:00Z'),
            IsDraft: false,
            OutboxState: 'None',
          },
          // Legacy persisted draft saved before our fix with IsExternal: true on same-domain colleague!
          {
            ID: s.draftId,
            ThreadID: s.threadId,
            AccountID: s.accountId,
            OwnerUserID: USER_ID,
            ProviderMessageID: `${s.providerThreadId}-draft`,
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SourceChannelKind: 'Email',
            SenderName: 'Alex Morgan',
            SenderAddress: 'alex@northstar.example',
            RecipientsJSON: JSON.stringify([{ Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: true }]),
            Subject: 'Re: Legacy Draft Thread',
            BodyPlainText: 'Saved reply body',
            ReceivedAt: new Date('2026-12-28T15:05:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T15:05:00Z'),
            IsDraft: true,
            OutboxState: 'None',
            MetadataJSON: JSON.stringify({}),
          },
        ],
        'MJ: Inbox Entity Links': [],
      };

      const provider = createTestProvider(tables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const driver = svc.ChannelRegistry.ResolveDriver(s.driverClass);
      const dispatchSpy = vi.spyOn(driver, 'DispatchMessage').mockResolvedValue({
        ProviderMessageID: `${s.providerThreadId}-sent`,
        ProviderThreadID: s.providerThreadId,
        SentAt: new Date().toISOString(),
      });
      const user = makeUser();

      // Normalized recipient sent consistently to PreviewAudience and SendDraft (matching L0 NormalizeRecipientClassification)
      const normalizedRecipients = [
        { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To' as const, IsExternal: false },
      ];
      const preview = await svc.PreviewAudience(provider, user, {
        AccountID: s.accountId,
        ThreadID: s.threadId,
        MessageKind: 'Reply',
        Recipients: normalizedRecipients,
      });
      expect(preview.Success).toBe(true);
      expect(preview.HasExternalRecipient).toBe(false);

      // R3-H6: Passing explicit empty Recipients: [] on an email draft MUST REJECT (never redirect to thread sender)!
      const rejectedEmpty = await svc.SendDraft(provider, user, s.draftId, {
        Recipients: [],
        ExternalAcknowledged: false,
      });
      expect(rejectedEmpty.Success).toBe(false);
      expect(dispatchSpy).not.toHaveBeenCalled();

      // R3-M3: Omitting options.Recipients on a legacy persisted same-domain email draft MUST still match
      // the normalized PreviewAudience hash and succeed on attempt 1!
      const sendDraftRes = await svc.SendDraft(provider, user, s.draftId, {
        ExpectedAudienceHash: preview.AudienceHash!,
        ExternalAcknowledged: false,
      });
      expect(sendDraftRes.Success).toBe(true);
      expect(sendDraftRes.OutboxState).toBe('Sent');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      dispatchSpy.mockRestore();
    }
  });

  it('fixes same-domain Email reply dispatch when org InternalDomains is empty while still blocking DB recipient tampering at dispatch', async () => {
    const threadId = '72000000-0000-4000-8000-000000000015';
    const tables: Record<string, TestRow[]> = {
      'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0 })],
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_OUTLOOK_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          OwnerUserID: USER_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alex Work Mail',
          AddressOrHandle: 'alex@northstar.example',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: threadId,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ID,
          ProviderThreadID: 'outlook-conv-1',
          Subject: 'Weekly Sync',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000050',
          ThreadID: threadId,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ID,
          ProviderMessageID: 'outlook-msg-1',
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Email',
          SenderName: 'Sam Patel',
          SenderAddress: 'sam@northstar.example',
          RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
          Subject: 'Weekly Sync',
          BodyPlainText: 'Agenda attached.',
          ReceivedAt: new Date('2026-12-28T16:00:00Z'),
          __mj_CreatedAt: new Date('2026-12-28T16:00:00Z'),
          IsDraft: false,
          OutboxState: 'None',
        },
      ],
      'MJ: Inbox Entity Links': [],
    };

    const provider = createTestProvider(tables);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const realOutlook = svc.ChannelRegistry.ResolveDriver('OutlookGraph');
    const dispatchSpy = vi.spyOn(realOutlook, 'DispatchMessage').mockResolvedValue({
      ProviderMessageID: 'outlook-sent-1',
      ProviderThreadID: 'outlook-conv-1',
      SentAt: new Date().toISOString(),
    });

    const user = makeUser();
    const detail = await svc.GetThread(provider, user, threadId);
    const expectedHash = ComputeAudienceHash(
      [{ Address: 'sam@northstar.example', Role: 'To', IsExternal: false }],
      TEST_SECRET,
    );
    expect(detail.AudienceHash).toBe(expectedHash);

    // Same-domain colleague reply with empty org InternalDomains MUST dispatch cleanly (not fail AudienceHash check!)
    const sent = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [{ Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }],
      Subject: 'Re: Weekly Sync',
      BodyPlainText: 'Looks great!',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(sent.Success).toBe(true);
    expect(sent.OutboxState).toBe('Sent');
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Queue with UndoWindowSeconds=10, then tamper with stored RecipientsJSON -> dispatch MUST fail closed!
    getFirstTableRow(tables, 'MJ: Inbox Governance Policies').UndoWindowSeconds = 10;
    const queued = await svc.SendOrReply(provider, user, {
      ThreadID: threadId,
      MessageKind: 'Reply',
      Recipients: [{ Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }],
      Subject: 'Re: Weekly Sync',
      BodyPlainText: 'Queued message',
      ExpectedAudienceHash: detail.AudienceHash!,
      ExternalAcknowledged: false,
    });
    expect(queued.Success).toBe(true);
    expect(queued.OutboxState).toBe('Queued Undo');

    const queuedRow = getTableRows(tables, 'MJ: Inbox Messages').find((m) =>
      UUIDsEqual(m.ID, queued.MessageID),
    );
    expect(queuedRow).toBeDefined();
    queuedRow!.RecipientsJSON = JSON.stringify([
      { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false },
      { Name: 'Attacker', Address: 'attacker@evil.io', Role: 'To', IsExternal: true },
    ]);

    const errors: string[] = [];
    const flushed = await svc.FlushDueOutboxMessages(
      provider,
      user,
      new Date(Date.now() + 60_000),
      (msg) => errors.push(msg),
    );
    const updatedRow = getTableRows(tables, 'MJ: Inbox Messages').find((m) =>
      UUIDsEqual(m.ID, queued.MessageID),
    );
    expect(updatedRow).toBeDefined();
    expect(flushed).toBe(0);
    expect(updatedRow!.OutboxState).toBe('Cancelled');
    expect(String(updatedRow!.OutboxError ?? '')).toMatch(/AudienceHash missing or does not match/i);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it('Astra Round 4 server regressions (R4-H1..H9, R4-H11, R4-H15, R4-M1..M3, R4-M10..M13): Graph pagination errors, same-name guest isolation, explicit guest classification, MJ Role/Project/Window/Write-Boundary readership, draft-aware preview, internal expansion guard, real ack persistence, null/malformed recipient rejection, and Teams attachment block', async () => {
    const user = makeUser();
    const tokenSpy = vi
      .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
      .mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: 'uca-teams-1',
        ExternalEmail: 'alex@northstar.example',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);
    try {

    // R4-H1: Incomplete/invalid/cyclic Graph /members pagination MUST fail closed on queue & dispatch!
    {
      const chatId = '19:r4h1-chat@thread.v2';
      const threadId = '74000000-0000-4000-8000-000000000001';
      const tables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0, RequireExternalSendConfirm: true })],
        'MJ: Inbox Channel Types': [
          { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACCOUNT_TEAMS_ID,
            ChannelTypeID: CH_TEAMS_ID,
            OwnerUserID: USER_ID,
            AccountScope: 'Personal',
            DisplayLabel: 'Alex Teams',
            AddressOrHandle: 'alex@northstar.example',
            UserConnectedAccountID: 'uca-teams-1',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACCOUNT_TEAMS_ID,
            OwnerUserID: USER_ID,
            ProviderThreadID: `teams-${chatId}`,
            Subject: 'Pagination Guard Chat',
            Status: 'Open',
            DeletionState: 'Active',
            IsExternalAudience: false,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '84000000-0000-4000-8000-000000000001',
            ThreadID: threadId,
            AccountID: ACCOUNT_TEAMS_ID,
            OwnerUserID: USER_ID,
            ProviderMessageID: `teams-${chatId}-m1`,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'Teams',
            SenderName: 'Sam Patel',
            SenderAddress: 'sam@northstar.example',
            RecipientsJSON: '[]',
            MetadataJSON: JSON.stringify({
              chatParticipants: [
                { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsExternal: false, IsSelf: true },
                { Name: 'Sam Patel', Address: 'sam@northstar.example', IsExternal: false, IsSelf: false },
              ],
            }),
            Subject: 'Pagination Guard Chat',
            BodyPlainText: 'Hi',
            ReceivedAt: new Date('2026-12-28T10:00:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
            IsDraft: false,
            OutboxState: 'None',
          },
        ],
        'MJ: Inbox Entity Links': [],
      };
      const provider = createTestProvider(tables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const badNextLinks: unknown[] = [
        'https://evil.example/v1.0/members',
        '   ',
        `https://graph.microsoft.com/v1.0/me/chats/${encodeURIComponent(chatId)}/members`,
      ];
      for (const badLink of badNextLinks) {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              value: [
                { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'uid-alex', tenantId: 't-home' },
                { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'uid-sam', tenantId: 't-home' },
              ],
              '@odata.nextLink': badLink,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        vi.stubGlobal('fetch', fetchMock);
        try {
          const blocked = await svc.SendOrReply(provider, user, {
            ThreadID: threadId,
            MessageKind: 'Reply',
            Recipients: [],
            Subject: 'Re: Pagination Guard Chat',
            BodyPlainText: 'Should block on bad nextLink',
          });
          expect(blocked.Success).toBe(false);
          expect(blocked.ErrorMessage).toMatch(/nextLink|unable to verify/i);
          expect(fetchMock).toHaveBeenCalledTimes(1);
        } finally {
          vi.unstubAllGlobals();
        }
      }

      // R4-M13: TeamsDelegatedChat MUST declare SupportsAttachments: false AND reject outbound attachments!
      const teamsDriver = svc.ChannelRegistry.ResolveDriver('TeamsDelegatedChat');
      expect(teamsDriver.Capabilities.SupportsAttachments).toBe(false);
      const fetchOk = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            value: [
              { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'uid-alex', tenantId: 't-home' },
              { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'uid-sam', tenantId: 't-home' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      vi.stubGlobal('fetch', fetchOk);
      try {
        const attBlocked = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'Re: Pagination Guard Chat',
          BodyPlainText: 'With attachment',
          Attachments: [
            {
              ID: 'att-teams-1',
              FileName: 'spec.txt',
              ContentType: 'text/plain',
              SizeBytes: 5,
              ContentBase64: Buffer.from('hello').toString('base64'),
            },
          ],
        });
        expect(attBlocked.Success).toBe(false);
        expect(attBlocked.ErrorMessage).toMatch(/attachment/i);
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // R4-H2 + R4-H3: Self without userId + same-name different-tenant guest without email MUST keep guest external;
    // confirmed guest role or cross-tenant member with internal-domain email MUST stay IsExternal=true!
    {
      const chatId = '19:r4h2h3-chat@thread.v2';
      const threadId = '74000000-0000-4000-8000-000000000002';
      const tables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0, RequireExternalSendConfirm: true })],
        'MJ: Inbox Channel Types': [
          { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACCOUNT_TEAMS_ID,
            ChannelTypeID: CH_TEAMS_ID,
            OwnerUserID: USER_ID,
            AccountScope: 'Personal',
            DisplayLabel: 'Alex Teams',
            AddressOrHandle: 'alex@northstar.example',
            UserConnectedAccountID: 'uca-teams-1',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACCOUNT_TEAMS_ID,
            OwnerUserID: USER_ID,
            ProviderThreadID: `teams-${chatId}`,
            Subject: 'Identity Collision Chat',
            Status: 'Open',
            DeletionState: 'Active',
            IsExternalAudience: true,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '84000000-0000-4000-8000-000000000002',
            ThreadID: threadId,
            AccountID: ACCOUNT_TEAMS_ID,
            OwnerUserID: USER_ID,
            ProviderMessageID: `teams-${chatId}-m1`,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'Teams',
            SenderName: 'Alex Morgan',
            SenderAddress: null,
            RecipientsJSON: '[]',
            Subject: 'Identity Collision Chat',
            BodyPlainText: 'Guest message',
            ReceivedAt: new Date('2026-12-28T10:00:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
            IsDraft: false,
            OutboxState: 'None',
          },
        ],
        'MJ: Inbox Entity Links': [],
      };
      const provider = createTestProvider(tables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            value: [
              // Self has verified email + tenantId, NO userId!
              { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: null, tenantId: 'tenant-home' },
              // Different-tenant guest sharing exact displayName and NO email (R4-H2)!
              { displayName: 'Alex Morgan', email: null, userId: 'guest-uid-99', tenantId: 'tenant-guest' },
              // Different-tenant guest WITH account-domain email + guest role (R4-H3)!
              { displayName: 'Contractor Pat', email: 'pat@northstar.example', userId: 'guest-uid-100', tenantId: 'tenant-partner', roles: ['guest'] },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      vi.stubGlobal('fetch', fetchMock);
      try {
        const preview = await svc.PreviewAudience(provider, user, {
          AccountID: ACCOUNT_TEAMS_ID,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(preview.Success).toBe(true);
        expect(preview.HasExternalRecipient).toBe(true);
        expect(preview.Recipients.map((r) => r.Address).sort()).toEqual(['guest-uid-99', 'pat@northstar.example']);
        expect(preview.Recipients.every((r) => r.IsExternal)).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // R4-H4 + R4-H5 + R4-H6 + R4-H7 + R4-H8 + R4-M1:
    // MJ Collaboration Role grants, expiration windows, inherited Project permissions, truncated
    // permission rejection, write-boundary TOCTOU rejection, draft-aware PreviewAudience (DraftMessageID),
    // internal membership expansion blocking omitted ExpectedAudienceHash, and paginated MJ: Users dispatch!
    {
      const chCollabId = '54000000-0000-4000-8000-000000000010';
      const accountCollabId = '64000000-0000-4000-8000-000000000010';
      const convId = '94000000-0000-4000-8000-000000000010';
      const threadId = '74000000-0000-4000-8000-000000000010';
      const projId = '94000000-0000-4000-8000-000000000099';
      const roleId = '94000000-0000-4000-8000-000000000088';
      const samId = '34000000-0000-4000-8000-000000000001';
      const roleUserId = '34000000-0000-4000-8000-000000000002';
      const expiredUserId = '34000000-0000-4000-8000-000000000003';
      const projOwnerId = '34000000-0000-4000-8000-000000000004';
      const carolId = '34000000-0000-4000-8000-000000000005';
      const lateJoinerId = '34000000-0000-4000-8000-000000000006';
      const draftId = '84000000-0000-4000-8000-000000000019';

      const tables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 0, RequireExternalSendConfirm: true })],
        'MJ: Inbox Channel Types': [
          { ID: chCollabId, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: accountCollabId,
            ChannelTypeID: chCollabId,
            OwnerUserID: USER_ID,
            AccountScope: 'Personal',
            DisplayLabel: 'Alex Collaboration',
            AddressOrHandle: 'alex@northstar.example',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: accountCollabId,
            OwnerUserID: USER_ID,
            ProviderThreadID: convId.toLowerCase(),
            Subject: 'Launch Plan',
            Status: 'Open',
            DeletionState: 'Active',
            IsExternalAudience: false,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '84000000-0000-4000-8000-000000000011',
            ThreadID: threadId,
            AccountID: accountCollabId,
            OwnerUserID: USER_ID,
            ProviderMessageID: 'cd-1',
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'MJ',
            SenderName: 'Sam Patel',
            SenderAddress: 'sam@northstar.example',
            RecipientsJSON: '[]',
            Subject: 'Launch Plan',
            BodyPlainText: 'Ready',
            ReceivedAt: new Date('2026-12-28T10:00:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
            IsDraft: false,
            OutboxState: 'None',
          },
          {
            ID: draftId,
            ThreadID: threadId,
            AccountID: accountCollabId,
            OwnerUserID: USER_ID,
            ProviderMessageID: 'draft-r4h7',
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SourceChannelKind: 'MJ',
            SenderName: 'Alex Morgan',
            SenderAddress: 'alex@northstar.example',
            RecipientsJSON: JSON.stringify([
              { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false },
            ]),
            Subject: 'Re: Launch Plan',
            BodyPlainText: 'Adding Carol',
            ReceivedAt: new Date('2026-12-28T10:05:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:05:00Z'),
            IsDraft: true,
            OutboxState: 'None',
          },
        ],
        'MJ: Conversations': [
          {
            ID: convId.toUpperCase(),
            UserID: USER_ID,
            ApplicationScope: 'Global',
            ApplicationID: null,
            ParentID: null,
            ProjectID: projId,
            AdditionalData: JSON.stringify({ inheritFolderAccess: true }),
            Name: 'Launch Plan',
            IsArchived: false,
          },
        ],
        'MJ: Projects': [
          { ID: projId, OwnerUserID: projOwnerId },
        ],
        'MJ: Resource Permissions': [
          {
            ID: 'p-1',
            ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
            ResourceRecordID: convId.toUpperCase(),
            Type: 'User',
            UserID: samId,
            Status: 'Approved',
          },
          {
            ID: 'p-2',
            ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
            ResourceRecordID: convId.toUpperCase(),
            Type: 'Role',
            RoleID: roleId,
            Status: 'Approved',
          },
          {
            ID: 'p-3-expired',
            ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
            ResourceRecordID: convId.toUpperCase(),
            Type: 'User',
            UserID: expiredUserId,
            Status: 'Approved',
            EndSharingAt: new Date('2020-01-01T00:00:00Z'),
          },
        ],
        'MJ: User Roles': [
          { ID: 'ur-1', UserID: roleUserId, RoleID: roleId },
        ],
        'MJ: Users': [
          { ID: USER_ID, Name: 'Alex Morgan', Email: 'alex@northstar.example', IsActive: true },
          { ID: samId, Name: 'Sam Patel', Email: 'sam@northstar.example', IsActive: true },
          { ID: roleUserId, Name: 'Role Reader', Email: 'role-reader@northstar.example', IsActive: true },
          { ID: expiredUserId, Name: 'Expired User', Email: 'expired@northstar.example', IsActive: true },
          { ID: projOwnerId, Name: 'Project Owner', Email: 'proj-owner@northstar.example', IsActive: true },
          { ID: carolId, Name: 'Carol New', Email: 'carol@northstar.example', IsActive: true },
          { ID: lateJoinerId, Name: 'Late Joiner', Email: 'late@northstar.example', IsActive: true },
        ],
        'MJ: Conversation Details': [
          { ID: 'cd-1', ConversationID: convId.toUpperCase(), Role: 'User', UserID: samId, Message: 'Ready', HiddenToUser: false, Status: 'Complete' },
        ],
        'MJ: Inbox Entity Links': [],
      };

      // Simulate EntityMaxRows=1 on MJ: Users too to prove R4-M1 paginated dispatch lookup!
      const provider = createTestProvider(tables, { EntityMaxRows: { 'MJ: Users': 1 } });
      const svc = new InboxService({ HmacSecret: TEST_SECRET });

      // R4-H4: Preview includes Sam + Role Reader + Project Owner, and excludes Expired User!
      const livePreview = await svc.PreviewAudience(provider, user, {
        AccountID: accountCollabId,
        ThreadID: threadId,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(livePreview.Success).toBe(true);
      expect(livePreview.Recipients.map((r) => r.Address).sort()).toEqual([
        'proj-owner@northstar.example',
        'role-reader@northstar.example',
        'sam@northstar.example',
      ]);

      // R4-H8: Draft originally saved with only [Sam]; live membership expanded internally ->
      // SendDraft(draftId, {}) WITHOUT ExpectedAudienceHash MUST REJECT!
      const blockedInternalExpansion = await svc.SendDraft(provider, user, draftId, {});
      expect(blockedInternalExpansion.Success).toBe(false);
      expect(blockedInternalExpansion.ErrorMessage).toMatch(/audience changed|ExpectedAudienceHash/i);

      // R4-H7: Save Carol as explicit addition via UpdateDraft -> PreviewAudience({ DraftMessageID, Recipients: [] })
      // MUST return [proj-owner, role-reader, sam, carol] + matching hash -> SendDraft succeeds cleanly!
      const upd = await svc.UpdateDraft(provider, user, draftId, {
        Recipients: [{ Name: 'Carol New', Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
      });
      expect(upd.Success).toBe(true);
      const draftAwarePreview = await svc.PreviewAudience(provider, user, {
        AccountID: accountCollabId,
        ThreadID: threadId,
        DraftMessageID: draftId,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(draftAwarePreview.Success).toBe(true);
      expect(draftAwarePreview.Recipients.map((r) => r.Address).sort()).toEqual([
        'carol@northstar.example',
        'proj-owner@northstar.example',
        'role-reader@northstar.example',
        'sam@northstar.example',
      ]);
      expect(draftAwarePreview.AudienceHash).toBe(upd.AudienceHash);

      // R4-H6: Inject a brand-new reader RIGHT BEFORE MJCollaboration.DispatchMessage executes
      // (after service verification!) -> write-boundary verification MUST reject with 0 details written!
      const collabDriver = svc.ChannelRegistry.ResolveDriver('MJCollaboration');
      const realDispatch = collabDriver.DispatchMessage.bind(collabDriver);
      let injectedLateReader = false;
      const interceptSpy = vi
        .spyOn(collabDriver, 'DispatchMessage')
        .mockImplementation(async (ctx, dispatchInput) => {
          if (!injectedLateReader) {
            injectedLateReader = true;
            tables['MJ: Resource Permissions'].push({
              ID: 'p-late-joiner',
              ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
              ResourceRecordID: convId.toUpperCase(),
              Type: 'User',
              UserID: lateJoinerId,
              Status: 'Approved',
            });
          }
          return realDispatch(ctx, dispatchInput);
        });
      const blockedAtBoundary = await svc.SendDraft(provider, user, draftId, {
        ExpectedAudienceHash: draftAwarePreview.AudienceHash!,
        ExternalAcknowledged: false,
      });
      expect(blockedAtBoundary.Success).toBe(false);
      expect(blockedAtBoundary.ErrorMessage).toMatch(/AudienceHash/i);
      expect(tables['MJ: Conversation Details'].filter((d) => d.ID !== 'cd-1')).toHaveLength(0);
      interceptSpy.mockRestore();

      // Re-preview including Late Joiner -> SendDraft now dispatches cleanly even with EntityMaxRows=1 on MJ: Users (R4-M1)!
      const refreshedPreview = await svc.PreviewAudience(provider, user, {
        AccountID: accountCollabId,
        ThreadID: threadId,
        DraftMessageID: draftId,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(refreshedPreview.Success).toBe(true);
      expect(refreshedPreview.Recipients.map((r) => r.Address)).toContain('late@northstar.example');
      const sentAfterRefresh = await svc.SendDraft(provider, user, draftId, {
        ExpectedAudienceHash: refreshedPreview.AudienceHash!,
        ExternalAcknowledged: false,
      });
      expect(sentAfterRefresh.Success).toBe(true);
      expect(sentAfterRefresh.OutboxState).toBe('Sent');
      expect(tables['MJ: Conversation Details'].filter((d) => d.ID !== 'cd-1')).toHaveLength(1);

      // R4-H5: Empty first permission page reporting TotalRowCount: 2 MUST fail closed!
      const origRunViews = provider.RunViews.bind(provider);
      provider.RunViews = async (paramsList, contextUser) => {
        const results = await origRunViews(paramsList, contextUser);
        return results.map((r, idx) =>
          paramsList[idx]?.EntityName === 'MJ: Resource Permissions'
            ? { ...r, Results: [], RowCount: 0, TotalRowCount: 2 }
            : r,
        );
      };
      const truncatedPreview = await svc.PreviewAudience(provider, user, {
        AccountID: accountCollabId,
        ThreadID: threadId,
        MessageKind: 'Reply',
        Recipients: [],
      });
      expect(truncatedPreview.Success).toBe(false);
      expect(truncatedPreview.ErrorMessage).toMatch(/truncated|incomplete/i);
      provider.RunViews = origRunViews;
    }

    // R4-H9 + R4-H15 + R4-M3:
    // 1) Queueing external message while RequireExternalSendConfirm=false does NOT manufacture ExternalAcknowledged=true;
    //    enabling RequireExternalSendConfirm=true before flush blocks dispatch!
    // 2) UpdateDraft/SendDraft reject explicit null Recipients without redirecting email draft!
    // 3) UpdateDraft with same-domain IsExternal=true matches omitted-recipient SendDraft!
    {
      const threadId = '74000000-0000-4000-8000-000000000020';
      const draftId = '84000000-0000-4000-8000-000000000022';
      const tables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ UndoWindowSeconds: 10, RequireExternalSendConfirm: false })],
        'MJ: Inbox Channel Types': [
          { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACCOUNT_OUTLOOK_ID,
            ChannelTypeID: CH_OUTLOOK_ID,
            OwnerUserID: USER_ID,
            AccountScope: 'Personal',
            DisplayLabel: 'Alex Mail',
            AddressOrHandle: 'alex@northstar.example',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACCOUNT_OUTLOOK_ID,
            OwnerUserID: USER_ID,
            ProviderThreadID: 'outlook-r4-1',
            Subject: 'Policy Change Test',
            Status: 'Open',
            DeletionState: 'Active',
            IsExternalAudience: true,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '84000000-0000-4000-8000-000000000021',
            ThreadID: threadId,
            AccountID: ACCOUNT_OUTLOOK_ID,
            OwnerUserID: USER_ID,
            ProviderMessageID: 'outlook-msg-r4-1',
            Direction: 'Inbound',
            MessageKind: 'Original',
            SourceChannelKind: 'Email',
            SenderName: 'External Partner',
            SenderAddress: 'partner@outside.io',
            RecipientsJSON: JSON.stringify([{ Name: 'Alex', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
            Subject: 'Policy Change Test',
            BodyPlainText: 'Hello',
            ReceivedAt: new Date('2026-12-28T10:00:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
            IsDraft: false,
            OutboxState: 'None',
          },
          {
            ID: draftId,
            ThreadID: threadId,
            AccountID: ACCOUNT_OUTLOOK_ID,
            OwnerUserID: USER_ID,
            ProviderMessageID: 'draft-r4-email',
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SourceChannelKind: 'Email',
            SenderName: 'Alex',
            SenderAddress: 'alex@northstar.example',
            RecipientsJSON: JSON.stringify([{ Name: 'Sam', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }]),
            Subject: 'Re: Policy Change Test',
            BodyPlainText: 'Internal reply draft',
            ReceivedAt: new Date('2026-12-28T10:05:00Z'),
            __mj_CreatedAt: new Date('2026-12-28T10:05:00Z'),
            IsDraft: true,
            OutboxState: 'None',
          },
        ],
        'MJ: Inbox Entity Links': [],
      };
      const provider = createTestProvider(tables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const outlookDriver = svc.ChannelRegistry.ResolveDriver('OutlookGraph');
      const dispatchSpy = vi.spyOn(outlookDriver, 'DispatchMessage').mockResolvedValue({
        ProviderMessageID: 'outlook-sent-r4',
        ProviderThreadID: 'outlook-r4-1',
        SentAt: new Date().toISOString(),
      });

      // R4-H9: Queue external message with ExternalAcknowledged=false while policy RequireExternalSendConfirm=false
      const extHash = ComputeAudienceHash(
        [{ Address: 'partner@outside.io', Role: 'To', IsExternal: true }],
        TEST_SECRET,
      );
      const queued = await svc.SendOrReply(provider, user, {
        ThreadID: threadId,
        MessageKind: 'Reply',
        Recipients: [{ Name: 'External Partner', Address: 'partner@outside.io', Role: 'To', IsExternal: true }],
        Subject: 'Re: Policy Change Test',
        BodyPlainText: 'Queued without ack',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: false,
      });
      expect(queued.Success).toBe(true);
      expect(queued.OutboxState).toBe('Queued Undo');
      const queuedRow = getTableRows(tables, 'MJ: Inbox Messages').find((m) =>
        UUIDsEqual(m.ID, queued.MessageID),
      );
      expect(queuedRow?.ExternalAcknowledged).toBe(false);

      // Admin enables RequireExternalSendConfirm=true during undo window -> flush MUST cancel!
      getFirstTableRow(tables, 'MJ: Inbox Governance Policies').ConfigJSON = JSON.stringify({
        InternalDomains: [],
        RequireExternalSendConfirm: true,
      });
      const flushed = await svc.FlushDueOutboxMessages(provider, user, new Date(Date.now() + 60_000));
      expect(flushed).toBe(0);
      const updatedQueuedRow = getTableRows(tables, 'MJ: Inbox Messages').find((m) =>
        UUIDsEqual(m.ID, queued.MessageID),
      );
      expect(updatedQueuedRow?.OutboxState).toBe('Cancelled');
      expect(dispatchSpy).not.toHaveBeenCalled();

      // R4-H15: Explicit Recipients: null MUST fail on UpdateDraft AND SendDraft without redirecting draft!
      const nullUpdate = await svc.UpdateDraft(provider, user, draftId, { Recipients: null });
      expect(nullUpdate.Success).toBe(false);
      expect(nullUpdate.ErrorMessage).toMatch(/null/i);
      const nullSend = await svc.SendDraft(provider, user, draftId, { Recipients: null });
      expect(nullSend.Success).toBe(false);
      expect(nullSend.ErrorMessage).toMatch(/null/i);

      // R4-M3: UpdateDraft passing legacy same-domain IsExternal: true produces exact same hash as omitted-recipient SendDraft!
      getFirstTableRow(tables, 'MJ: Inbox Governance Policies').UndoWindowSeconds = 0;
      const updSameDomain = await svc.UpdateDraft(provider, user, draftId, {
        Recipients: [{ Name: 'Sam', Address: 'sam@northstar.example', Role: 'To', IsExternal: true }],
      });
      expect(updSameDomain.Success).toBe(true);
      const sentSameDomain = await svc.SendDraft(provider, user, draftId, {
        ExpectedAudienceHash: updSameDomain.AudienceHash!,
        ExternalAcknowledged: false,
      });
      expect(sentSameDomain.Success).toBe(true);
      expect(sentSameDomain.OutboxState).toBe('Sent');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      dispatchSpy.mockRestore();
    }
    } finally {
      tokenSpy.mockRestore();
    }
  });

  it('Astra Round 5 server regressions (R5-H1..H3, R5-H5..H11, R5-M1..M4, R5-M9, R5-M11, R5-L3): malformed Graph members, Teams identity collisions & federated self-exclusion, Collaboration revocation/write-boundary/pagination/Agent-Channel/CS_AS, UpdateDraft review preservation, hashless internal drift, corrupt email draft fail-closed, non-boolean ack rejection, and Cancelled recovery', async () => {
    const user = makeUser('alex@northstar.example', 'Alex Morgan');
    const tokenSpy = vi
      .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
      .mockResolvedValue({
        AccessToken: 'mock-graph-token-r5',
        ConnectedAccountID: 'uca-teams-r5',
        ExternalEmail: 'alex@northstar.example',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

    try {
      // =========================================================================
      // Part 1: R5-H1 (malformed Graph members + explicit nextLink: null),
      // R5-H2 (colliding email guest & guest sharing sender email),
      // R5-H3 (email alias + same-name email-less participant + federatedUser),
      // R5-H9 (hashless internal conversation drift), R5-H11 (non-boolean ack),
      // R5-M4 (Address: null), R5-M11 (Cancelled + fresh AudienceHash on Teams dispatch mismatch)
      // =========================================================================
      {
        const threadId = '33000000-0000-4000-8000-000000005001';
        const msgId = '33000000-0000-4000-8000-000000005002';
        const chatId = '19:r5-teams-chat@thread.v2';
        const postedBodies: string[] = [];
        let explicitNullNextLink = false;
        let liveMembers: Array<Record<string, unknown>> = [
          {
            displayName: 'Alex Morgan',
            email: 'alex@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000001',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
          {
            displayName: 'Sam Patel',
            email: 'sam@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000002',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
        ];

        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes(`/me/chats/${encodeURIComponent(chatId)}/members`)) {
            return new Response(
              JSON.stringify({
                value: liveMembers,
                ...(explicitNullNextLink ? { '@odata.nextLink': null } : {}),
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes(`/me/chats/${encodeURIComponent(chatId)}/messages`) && init?.method === 'POST') {
            postedBodies.push(String(init.body ?? ''));
            return new Response(JSON.stringify({ id: 'teams-r5-sent' }), {
              status: 201,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }) as unknown as typeof fetch;

        const tables: Record<string, TestRow[]> = {
          'MJ: Inbox Governance Policies': [
            makePolicyRow({
              ConfigJSON: JSON.stringify({
                InternalDomains: ['northstar.example'],
                RequireExternalSendConfirm: true,
              }),
            }),
          ],
          'MJ: Inbox Channel Types': [
            {
              ID: CH_TEAMS_ID,
              Name: 'Microsoft Teams Chat',
              DriverClass: 'TeamsDelegatedChat',
              CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
              IsActive: true,
            },
          ],
          'MJ: Inbox Accounts': [
            {
              ID: ACCOUNT_TEAMS_ID,
              ChannelTypeID: CH_TEAMS_ID,
              OwnerUserID: USER_ID,
              AccountScope: 'Personal',
              DisplayLabel: 'Alex Teams',
              AddressOrHandle: 'alex@northstar.example',
              UserConnectedAccountID: 'uca-teams-r5',
              IsActive: true,
            },
          ],
          'MJ: Inbox Threads': [
            {
              ID: threadId,
              AccountID: ACCOUNT_TEAMS_ID,
              OwnerUserID: USER_ID,
              ProviderThreadID: `teams-${chatId}`,
              Subject: 'R5 Teams Chat',
              Status: 'Open',
              DeletionState: 'Active',
              IsExternalAudience: false,
              MessageCount: 1,
            },
          ],
          'MJ: Inbox Messages': [
            {
              ID: msgId,
              ThreadID: threadId,
              AccountID: ACCOUNT_TEAMS_ID,
              OwnerUserID: USER_ID,
              ProviderMessageID: 'teams-r5-m1',
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'Teams',
              SenderName: 'Sam Patel',
              SenderAddress: 'sam@northstar.example',
              RecipientsJSON: JSON.stringify([
                { Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false },
              ]),
              MetadataJSON: JSON.stringify({
                chatParticipants: [
                  { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
                  { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
                ],
              }),
              Subject: 'R5 Teams Chat',
              BodyPlainText: 'Initial internal message',
              ReceivedAt: new Date('2026-12-28T10:00:00Z'),
              __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
              IsDraft: false,
              OutboxState: 'None',
            },
          ],
          'MJ: Inbox Entity Links': [],
        };

        const provider = createTestProvider(tables);
        const svc = new InboxService({ HmacSecret: TEST_SECRET });
        const preview = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(preview.Success).toBe(true);
        expect(preview.AudienceHash).toBeTruthy();

        // R5-H1: Malformed Graph member `{}` and `{ id: 'membership-ID' }` and `@odata.nextLink: null` MUST fail closed!
        liveMembers.push({});
        const r5h1EmptyObj = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H1 empty',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: preview.AudienceHash!,
          ExternalAcknowledged: true,
        });
        expect(r5h1EmptyObj.Success).toBe(false);
        expect(postedBodies).toHaveLength(0);
        liveMembers.pop();

        liveMembers.push({ id: 'membership-ID' });
        const r5h1IdOnly = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H1 id only',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: preview.AudienceHash!,
          ExternalAcknowledged: true,
        });
        expect(r5h1IdOnly.Success).toBe(false);
        expect(postedBodies).toHaveLength(0);
        liveMembers.pop();

        explicitNullNextLink = true;
        const r5h1NullNext = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H1 null nextLink',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: preview.AudienceHash!,
          ExternalAcknowledged: true,
        });
        expect(r5h1NullNext.Success).toBe(false);
        expect(postedBodies).toHaveLength(0);
        explicitNullNextLink = false;

        // R5-H2 Case A: Cross-tenant guest with distinct userId sharing existing internal member's email!
        liveMembers.push({
          displayName: 'Sam Patel',
          email: 'sam@northstar.example',
          userId: 'bbbb0000-0000-4000-8000-000000000099',
          tenantId: 'tenant-external-guest',
          roles: ['guest'],
        });
        const r5h2CollidingMember = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H2 colliding email',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: preview.AudienceHash!,
          ExternalAcknowledged: true,
        });
        expect(r5h2CollidingMember.Success).toBe(false);
        expect(postedBodies).toHaveLength(0);
        liveMembers.pop();

        // R5-H2 Case B: Cross-tenant guest with distinct userId sharing the sender's own email!
        liveMembers.push({
          displayName: 'Alex External',
          email: 'alex@northstar.example',
          userId: 'cccc0000-0000-4000-8000-000000000099',
          tenantId: 'tenant-external-guest',
          roles: ['guest'],
        });
        const r5h2CollidingSelf = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H2 colliding self email',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: preview.AudienceHash!,
          ExternalAcknowledged: true,
        });
        expect(r5h2CollidingSelf.Success).toBe(false);
        expect(postedBodies).toHaveLength(0);

        // R5-H11: Non-boolean ExternalAcknowledged ("false") MUST be rejected at BOTH service and remote-op!
        const extPreview = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(extPreview.Success).toBe(true);
        expect(extPreview.HasExternalRecipient).toBe(true);
        const badAckInput: Record<string, unknown> = {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H11 bad ack',
          BodyPlainText: 'Must reject string false',
          ExpectedAudienceHash: extPreview.AudienceHash!,
          ExternalAcknowledged: 'false',
        };
        const r5h11Svc = await svc.SendOrReply(
          provider,
          user,
          badAckInput as unknown as Parameters<InboxService['SendOrReply']>[2],
        );
        expect(r5h11Svc.Success).toBe(false);
        expect(r5h11Svc.ErrorMessage).toMatch(/boolean/i);
        expect(postedBodies).toHaveLength(0);

        const replyOp = new InboxReplyToThreadServerOperation();
        const r5h11Op = await replyOp.ExecuteServer(
          {
            ThreadID: threadId,
            MessageKind: 'Reply',
            RecipientsJSON: '[]',
            Subject: 'R5-H11 op bad ack',
            BodyPlainText: 'Must reject',
            ExpectedAudienceHash: extPreview.AudienceHash!,
            ExternalAcknowledged: 'false' as unknown as boolean,
          },
          { provider, user },
        );
        expect(r5h11Op.Output?.Success).toBe(false);
        expect(r5h11Op.Output?.ErrorMessage).toMatch(/boolean/i);
        liveMembers.pop();

        // R5-H3: Account using an email alias + newly joined email-less same-name participant
        // MUST NOT be misidentified as self; federatedUser MUST classify as external!
        liveMembers = [
          {
            displayName: 'Alex Morgan',
            email: 'alex.alias@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000001',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
          {
            displayName: 'Sam Patel',
            email: 'sam@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000002',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
        ];
        const aliasPreview = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(aliasPreview.Success).toBe(true);
        liveMembers.push({
          displayName: 'Alex Morgan',
          userId: 'dddd0000-0000-4000-8000-000000000099',
          userIdentityType: 'federatedUser',
          roles: ['owner'],
        });
        const r5h3Blocked = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H3 federated same name',
          BodyPlainText: 'Must block',
          ExpectedAudienceHash: aliasPreview.AudienceHash!,
          ExternalAcknowledged: false,
        });
        expect(r5h3Blocked.Success).toBe(false);
        const fedPreview = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(fedPreview.Success).toBe(true);
        expect(fedPreview.HasExternalRecipient).toBe(true);

        // R5-H9: Hashless human conversation reply MUST reject when live internal membership drifted from persisted thread history!
        liveMembers = [
          {
            displayName: 'Alex Morgan',
            email: 'alex@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000001',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
          {
            displayName: 'Sam Patel',
            email: 'sam@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000002',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
          {
            displayName: 'Dana Internal',
            email: 'dana@northstar.example',
            userId: 'aaaa0000-0000-4000-8000-000000000003',
            tenantId: 'tenant-home',
            roles: ['owner'],
          },
        ];
        const r5h9HashlessDrift = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H9 hashless internal drift',
          BodyPlainText: 'Must reject hashless drift',
        });
        expect(r5h9HashlessDrift.Success).toBe(false);
        expect(r5h9HashlessDrift.AudienceHash).toBeTruthy();
        expect(r5h9HashlessDrift.ErrorMessage).toMatch(/audience changed|ExpectedAudienceHash/i);
        expect(postedBodies).toHaveLength(0);

        // R5-M4: Explicit Address: null with populated Name MUST be rejected, never stripped!
        const r5m4NullAddr = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [{ Name: 'Bad Entry', Address: null }],
        });
        expect(r5m4NullAddr.Success).toBe(false);
        expect(r5m4NullAddr.ErrorMessage).toMatch(/Address/i);

        // R5-M11: Last-moment Teams Graph write-boundary mismatch MUST return OutboxState: 'Cancelled' with fresh AudienceHash!
        const stablePreview = await svc.PreviewAudience(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(stablePreview.Success).toBe(true);
        let memberFetchCount = 0;
        const origFetchR5 = globalThis.fetch;
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes(`/me/chats/${encodeURIComponent(chatId)}/members`)) {
            memberFetchCount++;
            // On the final dispatch-boundary reread (3rd call: SendOrReply queue -> claimAndDispatch -> DispatchMessage),
            // inject a brand-new member to force InboxAudienceMismatchError inside TeamsDelegatedChatInboxProvider!
            const membersForCall =
              memberFetchCount >= 3
                ? [
                    ...liveMembers,
                    {
                      displayName: 'Last-Second Joiner',
                      email: 'late@northstar.example',
                      userId: 'eeee0000-0000-4000-8000-000000000099',
                      tenantId: 'tenant-home',
                      roles: ['owner'],
                    },
                  ]
                : liveMembers;
            return new Response(JSON.stringify({ value: membersForCall }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return origFetchR5(input, init);
        }) as unknown as typeof fetch;
        const r5m11Outcome = await svc.SendOrReply(provider, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-M11 boundary',
          BodyPlainText: 'Should cancel cleanly',
          ExpectedAudienceHash: stablePreview.AudienceHash!,
          ExternalAcknowledged: false,
        });
        expect(r5m11Outcome.Success).toBe(false);
        expect(r5m11Outcome.OutboxState).toBe('Cancelled');
        expect(r5m11Outcome.AudienceHash).toBeTruthy();
        expect(r5m11Outcome.AudienceHash).not.toBe(stablePreview.AudienceHash);
        expect(postedBodies).toHaveLength(0);

        // R5-M9: Shifting TotalRowCount in MJ: Inbox Messages pagination fails closed!
        const shiftingProv = createTestProvider(tables, {
          EntityMaxRows: { 'MJ: Inbox Messages': 1 },
          OverrideTotalRowCount: (entity, callIdx) =>
            entity === 'MJ: Inbox Messages' ? (callIdx === 0 ? 2 : 3) : undefined,
        });
        const r5m9Preview = await svc.PreviewAudience(shiftingProv, user, {
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(r5m9Preview.Success).toBe(false);
        expect(r5m9Preview.ErrorMessage).toMatch(/complete thread history/i);
      }

      // =========================================================================
      // Part 2: MJCollaboration R5-H5 (revoked Sam echoed roster), R5-H6 (race during
      // GetEntityObject('MJ: Conversation Details') + transactional rollback),
      // R5-H7 (EntityMaxRows: 1 + omitted TotalRowCount + missing ID + excess rows),
      // R5-H8 (UpdateDraft preserves unreviewed expansion), R5-M1 (Agent Channel),
      // R5-M2 (CS_AS mixed-case ResourceRecordID), R5-M3 (SendDraft Recipients: []),
      // R5-L3 (omitted Mode defaults to 'queue')
      // =========================================================================
      {
        const chCollabId = '44000000-0000-4000-8000-000000005001';
        const acctCollabId = '54000000-0000-4000-8000-000000005001';
        const threadId = '34000000-0000-4000-8000-000000005001';
        const origMsgId = '34000000-0000-4000-8000-000000005002';
        const draftId = '34000000-0000-4000-8000-000000005003';
        // Mixed-case UUID to exercise R5-M2 under CS_AS!
        const convIdMixed = 'AbCdEf01-2345-4678-9AbC-DeF012345678';
        const projId = '74000000-0000-4000-8000-000000005002';
        const samId = '84000000-0000-4000-8000-000000005001';
        const roleUserId = '84000000-0000-4000-8000-000000005002';
        const projOwnerId = '84000000-0000-4000-8000-000000005003';
        const carolId = '84000000-0000-4000-8000-000000005004';
        const sneakyJoinerId = '84000000-0000-4000-8000-000000005005';
        const roleId = '94000000-0000-4000-8000-000000005001';

        const makeCollabTables = (): Record<string, TestRow[]> => ({
          'MJ: Inbox Governance Policies': [
            makePolicyRow({
              ConfigJSON: JSON.stringify({
                InternalDomains: ['northstar.example'],
                RequireExternalSendConfirm: true,
              }),
            }),
          ],
          'MJ: Inbox Channel Types': [
            { ID: chCollabId, Name: 'MJ Collaboration', DriverClass: 'MJCollaboration', IsActive: true },
          ],
          'MJ: Inbox Accounts': [
            {
              ID: acctCollabId,
              ChannelTypeID: chCollabId,
              OwnerUserID: USER_ID,
              AccountScope: 'Personal',
              DisplayLabel: 'Alex Collab',
              AddressOrHandle: 'alex@northstar.example',
              IsActive: true,
            },
          ],
          'MJ: Inbox Threads': [
            {
              ID: threadId,
              AccountID: acctCollabId,
              OwnerUserID: USER_ID,
              ProviderThreadID: convIdMixed.toLowerCase(),
              Subject: 'R5 Collab Plan',
              Status: 'Open',
              DeletionState: 'Active',
              IsExternalAudience: false,
              MessageCount: 1,
            },
          ],
          'MJ: Inbox Messages': [
            {
              ID: origMsgId,
              ThreadID: threadId,
              AccountID: acctCollabId,
              OwnerUserID: USER_ID,
              ProviderMessageID: 'collab-r5-1',
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'MJ',
              SenderName: 'Sam Patel',
              SenderAddress: 'sam@northstar.example',
              RecipientsJSON: JSON.stringify([
                { Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false },
              ]),
              Subject: 'R5 Collab Plan',
              BodyPlainText: 'Kickoff',
              ReceivedAt: new Date('2026-12-28T10:00:00Z'),
              __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
              IsDraft: false,
              OutboxState: 'None',
            },
            {
              ID: draftId,
              ThreadID: threadId,
              AccountID: acctCollabId,
              OwnerUserID: USER_ID,
              ProviderMessageID: 'collab-r5-draft',
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SourceChannelKind: 'MJ',
              SenderName: 'Alex Morgan',
              SenderAddress: 'alex@northstar.example',
              RecipientsJSON: JSON.stringify([
                { Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false },
              ]),
              AudienceHash: ComputeAudienceHash(
                [{ Address: 'sam@northstar.example', Role: 'To', IsExternal: false }],
                TEST_SECRET,
              ),
              Subject: 'Re: R5 Collab Plan',
              BodyPlainText: 'Draft text',
              ReceivedAt: new Date('2026-12-28T10:05:00Z'),
              __mj_CreatedAt: new Date('2026-12-28T10:05:00Z'),
              IsDraft: true,
              OutboxState: 'None',
            },
          ],
          'MJ: Conversations': [
            {
              ID: convIdMixed,
              UserID: USER_ID,
              ApplicationScope: 'Global',
              ApplicationID: null,
              ParentID: null,
              ProjectID: projId,
              AdditionalData: JSON.stringify({ inheritFolderAccess: true }),
              Name: 'R5 Collab Plan',
              IsArchived: false,
            },
          ],
          'MJ: Projects': [{ ID: projId, OwnerUserID: projOwnerId }],
          'MJ: Resource Permissions': [
            {
              ID: 'rp-r5-1',
              ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
              ResourceRecordID: convIdMixed,
              Type: 'User',
              UserID: samId,
              Status: 'Approved',
            },
            {
              ID: 'rp-r5-2',
              ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
              ResourceRecordID: convIdMixed,
              Type: 'Role',
              RoleID: roleId,
              Status: 'Approved',
            },
          ],
          'MJ: User Roles': [{ ID: 'ur-r5-1', UserID: roleUserId, RoleID: roleId }],
          'MJ: Users': [
            { ID: USER_ID, Name: 'Alex Morgan', Email: 'alex@northstar.example', IsActive: true },
            { ID: samId, Name: 'Sam Patel', Email: 'sam@northstar.example', IsActive: true },
            { ID: roleUserId, Name: 'Role Reader', Email: 'role-reader@northstar.example', IsActive: true },
            { ID: projOwnerId, Name: 'Project Owner', Email: 'proj-owner@northstar.example', IsActive: true },
            { ID: carolId, Name: 'Carol New', Email: 'carol@northstar.example', IsActive: true },
            { ID: sneakyJoinerId, Name: 'Sneaky Joiner', Email: 'sneaky@northstar.example', IsActive: true },
          ],
          'MJ: Conversation Details': [
            { ID: 'collab-r5-1', ConversationID: convIdMixed, Role: 'User', UserID: samId, Message: 'Kickoff', HiddenToUser: false, Status: 'Complete' },
          ],
          'MJ: Inbox Entity Links': [],
        });

        // R5-H7 + R5-M2: EntityMaxRows=1 with omitted TotalRowCount AND CS_AS mixed-case ResourceRecordID!
        const tables = makeCollabTables();
        const csProvider = createTestProvider(tables, {
          CaseSensitiveFilter: true,
          EntityMaxRows: { 'MJ: Resource Permissions': 1 },
          OmitTotalRowCount: ['MJ: Resource Permissions'],
        });
        const svc = new InboxService({ HmacSecret: TEST_SECRET });
        const livePreview = await svc.PreviewAudience(csProvider, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(livePreview.Success).toBe(true);
        expect(livePreview.Recipients.map((r) => r.Address).sort()).toEqual([
          'proj-owner@northstar.example',
          'role-reader@northstar.example',
          'sam@northstar.example',
        ]);

        // R5-H5: Revoke Sam after preview, then echo livePreview.Recipients + hash -> MUST fail with 0 perms & 0 details!
        const perms = getTableRows(tables, 'MJ: Resource Permissions');
        const samPermIdx = perms.findIndex((p) => p.UserID === samId);
        expect(samPermIdx).toBeGreaterThanOrEqual(0);
        const [removedSamPerm] = perms.splice(samPermIdx, 1);
        const r5h5Outcome = await svc.SendOrReply(csProvider, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: livePreview.Recipients,
          Subject: 'R5-H5 revocation',
          BodyPlainText: 'Must not re-grant Sam',
          ExpectedAudienceHash: livePreview.AudienceHash!,
        });
        expect(r5h5Outcome.Success).toBe(false);
        expect(perms.some((p) => p.UserID === samId)).toBe(false);
        expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'collab-r5-1')).toHaveLength(0);
        perms.push(removedSamPerm!);

        // R5-H8: UpdateDraft specifying only Sam when live audience expanded -> hashless SendDraft STILL rejected!
        const updOnlySam = await svc.UpdateDraft(csProvider, user, draftId, {
          Recipients: [{ Name: 'Sam Patel', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }],
        });
        expect(updOnlySam.Success).toBe(true);
        const r5h8Blocked = await svc.SendDraft(csProvider, user, draftId, {});
        expect(r5h8Blocked.Success).toBe(false);
        expect(r5h8Blocked.ErrorMessage).toMatch(/audience changed|ExpectedAudienceHash/i);

        // R5-M3: UpdateDraft adds Carol; PreviewAudience({ DraftMessageID, Recipients: [] }) AND
        // SendDraft({ Recipients: [], ExpectedAudienceHash }) BOTH preserve Carol cleanly!
        const updCarol = await svc.UpdateDraft(csProvider, user, draftId, {
          Recipients: [{ Name: 'Carol New', Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
        });
        expect(updCarol.Success).toBe(true);
        const previewWithCarol = await svc.PreviewAudience(csProvider, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          DraftMessageID: draftId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(previewWithCarol.Success).toBe(true);
        expect(previewWithCarol.AudienceHash).toBe(updCarol.AudienceHash);

        // R5-H6 Case A: Inject sneaky joiner DURING GetEntityObject('MJ: Conversation Details') -> blocked with 0 details & Cancelled!
        let injectedDuringDetailAlloc = false;
        const raceAllocProvider = createTestProvider(tables, {
          OnGetEntityObject: (entityName) => {
            if (entityName === 'MJ: Conversation Details' && !injectedDuringDetailAlloc) {
              injectedDuringDetailAlloc = true;
              getTableRows(tables, 'MJ: Resource Permissions').push({
                ID: 'rp-r5-sneaky-alloc',
                ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
                ResourceRecordID: convIdMixed,
                Type: 'User',
                UserID: sneakyJoinerId,
                Status: 'Approved',
              });
            }
          },
        });
        const r5h6AllocBlocked = await svc.SendDraft(raceAllocProvider, user, draftId, {
          Recipients: [],
          ExpectedAudienceHash: previewWithCarol.AudienceHash!,
        });
        expect(r5h6AllocBlocked.Success).toBe(false);
        expect(r5h6AllocBlocked.OutboxState).toBe('Cancelled');
        expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'collab-r5-1')).toHaveLength(0);

        // R5-H6 Case B: On a transactional provider, inject a reader DURING detail.Save() -> transaction rolls back BOTH perm & detail!
        const txTables = makeCollabTables();
        const txProv = createTestProvider(txTables, {
          SimulateTransaction: true,
          OnAfterSave: (entityName) => {
            if (entityName === 'MJ: Conversation Details') {
              getTableRows(txTables, 'MJ: Resource Permissions').push({
                ID: 'rp-r5-sneaky-tx',
                ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
                ResourceRecordID: convIdMixed,
                Type: 'User',
                UserID: sneakyJoinerId,
                Status: 'Approved',
              });
            }
          },
        });
        const txPreview = await svc.PreviewAudience(txProv, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(txPreview.Success).toBe(true);
        const txBlocked = await svc.SendOrReply(txProv, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: 'R5-H6 tx rollback',
          BodyPlainText: 'Must roll back',
          ExpectedAudienceHash: txPreview.AudienceHash!,
        });
        expect(txBlocked.Success).toBe(false);
        expect(txBlocked.OutboxState).toBe('Cancelled');
        expect(getTableRows(txTables, 'MJ: Conversation Details').filter((d) => d.ID !== 'collab-r5-1')).toHaveLength(0);

        // R5-M3 clean SendDraft with Recipients: [] after refreshing preview (including sneaky joiner from tables)
        const refreshedWithCarol = await svc.PreviewAudience(csProvider, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          DraftMessageID: draftId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(refreshedWithCarol.Success).toBe(true);
        const sentM3 = await svc.SendDraft(csProvider, user, draftId, {
          Recipients: [],
          ExpectedAudienceHash: refreshedWithCarol.AudienceHash!,
        });
        expect(sentM3.Success).toBe(true);
        expect(sentM3.OutboxState).toBe('Sent');
        expect(getTableRows(tables, 'MJ: Conversation Details').filter((d) => d.ID !== 'collab-r5-1')).toHaveLength(1);

        // R5-H7: Missing row ID & excess rows (rows > TotalRowCount) fail closed!
        const corruptIdTables = makeCollabTables();
        getTableRows(corruptIdTables, 'MJ: Resource Permissions').push({
          ID: '',
          ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
          ResourceRecordID: convIdMixed,
          Type: 'User',
          UserID: carolId,
          Status: 'Approved',
        });
        const corruptIdRes = await svc.PreviewAudience(createTestProvider(corruptIdTables), user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(corruptIdRes.Success).toBe(false);

        const excessRowsProvider = createTestProvider(makeCollabTables(), {
          OverrideTotalRowCount: (entity) =>
            entity === 'MJ: Resource Permissions' ? 1 : undefined,
        });
        const excessRes = await svc.PreviewAudience(excessRowsProvider, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(excessRes.Success).toBe(false);

        // R5-M1: Agent Channel readership uses ONLY conv.UserID + MJ: Agent Channel Participants
        // (ignores ordinary resource permissions and inherited project owner) and rejects adding a reader!
        const agentTables = makeCollabTables();
        const agentConv = getFirstTableRow(agentTables, 'MJ: Conversations');
        agentConv.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL;
        agentTables['MJ: Agent Channel Participants'] = [
          { ID: 'acp-1', AgentChannelID: convIdMixed, UserID: samId },
        ];
        const agentProv = createTestProvider(agentTables);
        const agentPreview = await svc.PreviewAudience(agentProv, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [],
        });
        expect(agentPreview.Success).toBe(true);
        expect(agentPreview.Recipients.map((r) => r.Address)).toEqual(['sam@northstar.example']);
        const agentAddRejected = await svc.SendOrReply(agentProv, user, {
          AccountID: acctCollabId,
          ThreadID: threadId,
          MessageKind: 'Reply',
          Recipients: [{ Name: 'Carol New', Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
          Subject: 'R5-M1 agent add',
          BodyPlainText: 'Must not grant ordinary resource permission on Agent Channel',
        });
        expect(agentAddRejected.Success).toBe(false);
        expect(agentAddRejected.ErrorMessage).toMatch(/Agent Channel/i);

        // R5-L3: Direct consumer calling ResolveConversationReplyAudience without Mode compiles & defaults conservatively!
        const directCollab = new MJCollaborationInboxProvider();
        const directRes = await directCollab.ResolveConversationReplyAudience(
          {
            Provider: agentProv,
            Principal: { UserID: USER_ID, ContextUser: user },
            ChannelType: getFirstTableRow(agentTables, 'MJ: Inbox Channel Types') as never,
            Account: getFirstTableRow(agentTables, 'MJ: Inbox Accounts') as never,
            HmacSecret: TEST_SECRET,
            InternalDomains: ['northstar.example'],
          },
          {
            ThreadProviderID: convIdMixed,
            MessageKind: 'Reply',
            ThreadMessages: [],
            RequestedRecipients: [],
          },
        );
        expect(directRes?.Authoritative).toBe(true);
        expect(directRes?.Recipients.map((r) => r.Address)).toEqual(['sam@northstar.example']);
      }

      // =========================================================================
      // Part 3: R5-H10 — Corrupt persisted email RecipientsJSON fails closed in SendDraft
      // (NEVER redirects a damaged draft to the canonical inbound sender!)
      // =========================================================================
      {
        const threadId = '35000000-0000-4000-8000-000000005001';
        const origMsgId = '35000000-0000-4000-8000-000000005002';
        const draftId = '35000000-0000-4000-8000-000000005003';
        const tables: Record<string, TestRow[]> = {
          'MJ: Inbox Governance Policies': [
            makePolicyRow({
              ConfigJSON: JSON.stringify({
                InternalDomains: ['northstar.example'],
                RequireExternalSendConfirm: false,
              }),
            }),
          ],
          'MJ: Inbox Channel Types': [
            { ID: CH_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
          ],
          'MJ: Inbox Accounts': [
            {
              ID: ACCOUNT_OUTLOOK_ID,
              ChannelTypeID: CH_OUTLOOK_ID,
              OwnerUserID: USER_ID,
              AccountScope: 'Personal',
              DisplayLabel: 'Alex Outlook',
              AddressOrHandle: 'alex@northstar.example',
              IsActive: true,
            },
          ],
          'MJ: Inbox Threads': [
            {
              ID: threadId,
              AccountID: ACCOUNT_OUTLOOK_ID,
              OwnerUserID: USER_ID,
              ProviderThreadID: 'outlook-r5h10',
              Subject: 'Confidential',
              Status: 'Open',
              DeletionState: 'Active',
              IsExternalAudience: true,
              MessageCount: 1,
            },
          ],
          'MJ: Inbox Messages': [
            {
              ID: origMsgId,
              ThreadID: threadId,
              AccountID: ACCOUNT_OUTLOOK_ID,
              OwnerUserID: USER_ID,
              ProviderMessageID: 'outlook-r5h10-in',
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'Email',
              SenderName: 'External Sender',
              SenderAddress: 'stranger@outside.io',
              RecipientsJSON: JSON.stringify([
                { Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Confidential',
              BodyPlainText: 'Hello',
              ReceivedAt: new Date('2026-12-28T10:00:00Z'),
              __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'),
              IsDraft: false,
              OutboxState: 'None',
            },
            {
              ID: draftId,
              ThreadID: threadId,
              AccountID: ACCOUNT_OUTLOOK_ID,
              OwnerUserID: USER_ID,
              ProviderMessageID: 'outlook-r5h10-draft',
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SourceChannelKind: 'Email',
              SenderName: 'Alex Morgan',
              SenderAddress: 'alex@northstar.example',
              RecipientsJSON: '{corrupt-json!!!',
              Subject: 'Re: Confidential',
              BodyPlainText: 'Secret BCC note',
              ReceivedAt: new Date('2026-12-28T10:05:00Z'),
              __mj_CreatedAt: new Date('2026-12-28T10:05:00Z'),
              IsDraft: true,
              OutboxState: 'None',
            },
          ],
          'MJ: Inbox Entity Links': [],
        };
        const provider = createTestProvider(tables);
        const svc = new InboxService({ HmacSecret: TEST_SECRET });
        const outlookDriver = svc.ChannelRegistry.ResolveDriver('OutlookGraph');
        const dispatchSpy = vi.spyOn(outlookDriver, 'DispatchMessage').mockResolvedValue({
          ProviderMessageID: 'should-not-send',
          ProviderThreadID: 'outlook-r5h10',
          SentAt: new Date().toISOString(),
        });
        const corruptDraftRes = await svc.SendDraft(provider, user, draftId, {});
        expect(corruptDraftRes.Success).toBe(false);
        expect(corruptDraftRes.ErrorMessage).toMatch(/malformed|corrupt|JSON/i);
        expect(dispatchSpy).not.toHaveBeenCalled();

        // R6-9: Whitespace-only persisted RecipientsJSON ('    ') MUST fail closed, never redirect!
        const draftRow = getTableRows(tables, 'MJ: Inbox Messages').find((m) => UUIDsEqual(m.ID, draftId))!;
        draftRow.RecipientsJSON = '    ';
        const whitespaceRes = await svc.SendDraft(provider, user, draftId, {});
        expect(whitespaceRes.Success).toBe(false);
        expect(whitespaceRes.ErrorMessage).toMatch(/empty or whitespace/i);
        expect(dispatchSpy).not.toHaveBeenCalled();
        dispatchSpy.mockRestore();
      }
    } finally {
      tokenSpy.mockRestore();
    }
  });

  it('Astra Round 6 probe regressions (R6-1..R6-9): Teams userId replacement & anonymous namesake preservation, Original-on-existing-thread drift block, non-string ExpectedAudienceHash safety, Collaboration empty-email reader block, revoke+UpdateDraft vs direct add, added-user email mutation before save, and CS_AS mixed-case User.Email lookup', async () => {
    const user = makeUser('alex@northstar.example', 'Alex Morgan');
    const tokenSpy = vi
      .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
      .mockResolvedValue({
        AccessToken: 'mock-graph-token-r6',
        ConnectedAccountID: 'uca-teams-r6',
        ExternalEmail: 'alex@northstar.example',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

    try {
      // Part 1: Teams R6-1, R6-2, R6-3, R6-4
      const threadId = '36000000-0000-4000-8000-000000006001';
      const msgId = '36000000-0000-4000-8000-000000006002';
      const chatId = '19:r6-teams@thread.v2';
      const postedBodies: string[] = [];
      const liveMembers: Array<Record<string, unknown>> = [
        { displayName: 'Alex Morgan', email: 'alex@northstar.example', userId: 'aa000000-0000-4000-8000-000000000001', tenantId: 't-home', roles: ['owner'] },
        { displayName: 'Sam Patel', email: 'sam@northstar.example', userId: 'aa000000-0000-4000-8000-000000000002', tenantId: 't-home', roles: ['owner'] },
      ];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes(`/me/chats/${encodeURIComponent(chatId)}/members`)) {
          return new Response(JSON.stringify({ value: liveMembers }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes(`/me/chats/${encodeURIComponent(chatId)}/messages`) && init?.method === 'POST') {
          postedBodies.push(String(init.body ?? ''));
          return new Response(JSON.stringify({ id: 'teams-r6-sent' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as unknown as typeof fetch;

      const teamsTables: Record<string, TestRow[]> = {
        'MJ: Inbox Governance Policies': [makePolicyRow({ ConfigJSON: JSON.stringify({ InternalDomains: ['northstar.example'], RequireExternalSendConfirm: true }) })],
        'MJ: Inbox Channel Types': [{ ID: CH_TEAMS_ID, Name: 'Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
        'MJ: Inbox Accounts': [{ ID: ACCOUNT_TEAMS_ID, ChannelTypeID: CH_TEAMS_ID, OwnerUserID: USER_ID, AccountScope: 'Personal', DisplayLabel: 'Alex Teams', AddressOrHandle: 'alex@northstar.example', UserConnectedAccountID: 'uca-teams-r6', IsActive: true }],
        'MJ: Inbox Threads': [{ ID: threadId, AccountID: ACCOUNT_TEAMS_ID, OwnerUserID: USER_ID, ProviderThreadID: `teams-${chatId}`, Subject: 'R6 Teams', Status: 'Open', DeletionState: 'Active', IsExternalAudience: false, MessageCount: 1 }],
        'MJ: Inbox Messages': [{
          ID: msgId, ThreadID: threadId, AccountID: ACCOUNT_TEAMS_ID, OwnerUserID: USER_ID, ProviderMessageID: 'r6-m1',
          Direction: 'Inbound', MessageKind: 'Original', SourceChannelKind: 'Teams', SenderName: 'Sam Patel', SenderAddress: 'sam@northstar.example',
          RecipientsJSON: JSON.stringify([{ Name: 'Alex Morgan', Address: 'alex@northstar.example', Role: 'To', IsExternal: false }]),
          MetadataJSON: JSON.stringify({ chatParticipants: [{ Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false }, { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false }] }),
          Subject: 'R6 Teams', BodyPlainText: 'Hi', ReceivedAt: new Date('2026-12-28T10:00:00Z'), __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'), IsDraft: false, OutboxState: 'None',
        }],
        'MJ: Inbox Entity Links': [],
      };
      const teamsProv = createTestProvider(teamsTables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const prev = await svc.PreviewAudience(teamsProv, user, { ThreadID: threadId, MessageKind: 'Reply', Recipients: [] });
      expect(prev.Success).toBe(true);

      // R6-1: Replacing member userId (same email!) MUST invalidate AudienceHash!
      liveMembers[1]!.userId = 'aa000000-0000-4000-8000-000000000099';
      const uidReplaced = await svc.SendOrReply(teamsProv, user, {
        ThreadID: threadId, MessageKind: 'Reply', Recipients: [], Subject: 'R6-1', BodyPlainText: 'Must block', ExpectedAudienceHash: prev.AudienceHash!,
      });
      expect(uidReplaced.Success).toBe(false);
      expect(postedBodies).toHaveLength(0);

      // R6-2: Two anonymous display-name-only members sharing a name MUST NOT collapse into same hash!
      liveMembers.push({ displayName: 'Anon Sam' });
      const anon1 = await svc.PreviewAudience(teamsProv, user, { ThreadID: threadId, MessageKind: 'Reply', Recipients: [] });
      liveMembers.push({ displayName: 'Anon Sam' });
      const anon2 = await svc.PreviewAudience(teamsProv, user, { ThreadID: threadId, MessageKind: 'Reply', Recipients: [] });
      expect(anon1.Recipients.length).toBe(2);
      expect(anon2.Recipients.length).toBe(3);
      expect(anon1.AudienceHash).not.toBe(anon2.AudienceHash);
      liveMembers.splice(2);

      // R6-3: MessageKind: 'Original' targeting an existing conversation thread with internal drift MUST reject without ExpectedAudienceHash!
      liveMembers.push({ displayName: 'Dana', email: 'dana@northstar.example', userId: 'aa000000-0000-4000-8000-000000000003', tenantId: 't-home', roles: ['owner'] });
      const origDrift = await svc.SendOrReply(teamsProv, user, {
        ThreadID: threadId, MessageKind: 'Original', Recipients: prev.Recipients, Subject: 'R6-3', BodyPlainText: 'Must reject',
      });
      expect(origDrift.Success).toBe(false);
      expect(postedBodies).toHaveLength(0);

      // R6-4: Non-string ExpectedAudienceHash ({}) returns structured validation error (never crashes Buffer.from!)
      const badHashObj: Record<string, unknown> = {
        ThreadID: threadId, MessageKind: 'Reply', Recipients: [], Subject: 'R6-4', BodyPlainText: 'Check', ExpectedAudienceHash: {},
      };
      const badHashRes = await svc.SendOrReply(teamsProv, user, badHashObj as unknown as Parameters<InboxService['SendOrReply']>[2]);
      expect(badHashRes.Success).toBe(false);
      expect(badHashRes.ErrorMessage).toMatch(/string/i);

      // Part 2: MJCollaboration R6-5, R6-6, R6-7, R6-8
      const chCollabId = '46000000-0000-4000-8000-000000006001';
      const acctCollabId = '56000000-0000-4000-8000-000000006001';
      const cThreadId = '36000000-0000-4000-8000-000000006101';
      const cOrigId = '36000000-0000-4000-8000-000000006102';
      const cDraftId = '36000000-0000-4000-8000-000000006103';
      const convId = '76000000-0000-4000-8000-000000006101';
      const samId = '86000000-0000-4000-8000-000000006001';
      const bobId = '86000000-0000-4000-8000-000000006002';
      const carolId = '86000000-0000-4000-8000-000000006003';
      const makeTables = (): Record<string, TestRow[]> => ({
        'MJ: Inbox Governance Policies': [makePolicyRow({ ConfigJSON: JSON.stringify({ InternalDomains: ['northstar.example'] }) })],
        'MJ: Inbox Channel Types': [{ ID: chCollabId, Name: 'MJ Collaboration', DriverClass: 'MJCollaboration', IsActive: true }],
        'MJ: Inbox Accounts': [{ ID: acctCollabId, ChannelTypeID: chCollabId, OwnerUserID: USER_ID, AccountScope: 'Personal', DisplayLabel: 'Alex Collab', AddressOrHandle: 'alex@northstar.example', IsActive: true }],
        'MJ: Inbox Threads': [{ ID: cThreadId, AccountID: acctCollabId, OwnerUserID: USER_ID, ProviderThreadID: convId, Subject: 'R6 Collab', Status: 'Open', DeletionState: 'Active', IsExternalAudience: false, MessageCount: 1 }],
        'MJ: Inbox Messages': [
          { ID: cOrigId, ThreadID: cThreadId, AccountID: acctCollabId, OwnerUserID: USER_ID, ProviderMessageID: 'c-r6-1', Direction: 'Inbound', MessageKind: 'Original', SourceChannelKind: 'MJ', SenderName: 'Sam', SenderAddress: 'sam@northstar.example', RecipientsJSON: '[]', Subject: 'R6 Collab', BodyPlainText: 'Hi', ReceivedAt: new Date('2026-12-28T10:00:00Z'), __mj_CreatedAt: new Date('2026-12-28T10:00:00Z'), IsDraft: false, OutboxState: 'None' },
          { ID: cDraftId, ThreadID: cThreadId, AccountID: acctCollabId, OwnerUserID: USER_ID, ProviderMessageID: 'c-r6-draft', Direction: 'Outbound', MessageKind: 'Reply', SourceChannelKind: 'MJ', SenderName: 'Alex', SenderAddress: 'alex@northstar.example', RecipientsJSON: JSON.stringify([{ Name: 'Sam', Address: 'sam@northstar.example', Role: 'To', IsExternal: false }]), Subject: 'Re: R6 Collab', BodyPlainText: 'Draft', ReceivedAt: new Date('2026-12-28T10:05:00Z'), __mj_CreatedAt: new Date('2026-12-28T10:05:00Z'), IsDraft: true, OutboxState: 'None' },
        ],
        'MJ: Conversations': [{ ID: convId, UserID: USER_ID, ApplicationScope: 'Global', ApplicationID: null, ParentID: null, ProjectID: null, Name: 'R6 Collab', IsArchived: false }],
        'MJ: Resource Permissions': [
          { ID: 'rp-6-1', ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427', ResourceRecordID: convId, Type: 'User', UserID: samId, Status: 'Approved' },
          { ID: 'rp-6-2', ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427', ResourceRecordID: convId, Type: 'User', UserID: bobId, Status: 'Approved' },
        ],
        'MJ: Users': [
          { ID: USER_ID, Name: 'Alex', Email: 'alex@northstar.example', IsActive: true },
          { ID: samId, Name: 'Sam', Email: 'Sam@Northstar.Example', IsActive: true },
          { ID: bobId, Name: 'Bob', Email: 'bob@northstar.example', IsActive: true },
          { ID: carolId, Name: 'Carol', Email: 'carol@northstar.example', IsActive: true },
        ],
        'MJ: Conversation Details': [
          { ID: 'c-r6-1', ConversationID: convId, Role: 'User', UserID: samId, Message: 'Hi', HiddenToUser: false, Status: 'Complete' },
        ],
        'MJ: Inbox Entity Links': [],
      });

      // R6-6 Case A (direct add): Preview([carol]) -> SendOrReply([carol], ExpectedAudienceHash) succeeds cleanly!
      // R6-8: Mixed-case Sam@Northstar.Example also resolves cleanly!
      const directTables = makeTables();
      const directProv = createTestProvider(directTables, { CaseSensitiveFilter: true });
      const prevDirect = await svc.PreviewAudience(directProv, user, {
        AccountID: acctCollabId, ThreadID: cThreadId, MessageKind: 'Reply', Recipients: [{ Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
      });
      expect(prevDirect.Success).toBe(true);
      expect(prevDirect.Recipients.map((r) => r.Address.toLowerCase()).sort()).toEqual(['bob@northstar.example', 'carol@northstar.example', 'sam@northstar.example']);
      const sentDirect = await svc.SendOrReply(directProv, user, {
        AccountID: acctCollabId, ThreadID: cThreadId, MessageKind: 'Reply', Recipients: [{ Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
        Subject: 'R6-6 direct add', BodyPlainText: 'Welcome Carol', ExpectedAudienceHash: prevDirect.AudienceHash!,
      });
      expect(sentDirect.Success).toBe(true);
      expect(sentDirect.OutboxState).toBe('Sent');

      // R6-6 Case B (revoke + UpdateDraft echoed roster): MUST NOT restore revoked Sam!
      const revokeTables = makeTables();
      const revokeProv = createTestProvider(revokeTables);
      const beforeRevokePrev = await svc.PreviewAudience(revokeProv, user, { AccountID: acctCollabId, ThreadID: cThreadId, MessageKind: 'Reply', Recipients: [] });
      getTableRows(revokeTables, 'MJ: Resource Permissions').shift(); // revoke Sam!
      await svc.UpdateDraft(revokeProv, user, cDraftId, { Recipients: beforeRevokePrev.Recipients });
      const echoDraftSend = await svc.SendDraft(revokeProv, user, cDraftId, { Recipients: [], ExpectedAudienceHash: beforeRevokePrev.AudienceHash! });
      expect(echoDraftSend.Success).toBe(false);
      expect(getTableRows(revokeTables, 'MJ: Resource Permissions').some((p) => p.UserID === samId)).toBe(false);

      // R6-5: Active reader with empty Email MUST fail closed (never silently omitted from AudienceHash)!
      const emptyEmailTables = makeTables();
      getTableRows(emptyEmailTables, 'MJ: Resource Permissions').push({
        ID: 'rp-6-empty', ResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427', ResourceRecordID: convId, Type: 'User', UserID: carolId, Status: 'Approved',
      });
      getTableRows(emptyEmailTables, 'MJ: Users').find((u) => u.ID === carolId)!.Email = '';
      const emptyEmailRes = await svc.PreviewAudience(createTestProvider(emptyEmailTables), user, {
        AccountID: acctCollabId, ThreadID: cThreadId, MessageKind: 'Reply', Recipients: [],
      });
      expect(emptyEmailRes.Success).toBe(false);
      expect(emptyEmailRes.ErrorMessage).toMatch(/missing an email/i);

      // R6-7: Added recipient's email mutated during GetEntityObject('MJ: Conversation Details') -> blocked on BOTH non-tx AND tx with 0 perms & 0 details!
      for (const tx of [false, true]) {
        const mutTables = makeTables();
        const mutProv = createTestProvider(mutTables, {
          SimulateTransaction: tx,
          OnGetEntityObject: (entityName) => {
            if (entityName === 'MJ: Conversation Details') {
              getTableRows(mutTables, 'MJ: Users').find((u) => u.ID === carolId)!.Email = 'changed@outside.io';
            }
          },
        });
        const updAdd = await svc.UpdateDraft(mutProv, user, cDraftId, {
          Recipients: [{ Address: 'carol@northstar.example', Role: 'To', IsExternal: false }],
        });
        expect(updAdd.Success).toBe(true);
        const blockedMut = await svc.SendDraft(mutProv, user, cDraftId, {
          Recipients: [],
          ExpectedAudienceHash: updAdd.AudienceHash!,
        });
        expect(blockedMut.Success).toBe(false);
        expect(blockedMut.OutboxState).toBe('Cancelled');
        expect(getTableRows(mutTables, 'MJ: Resource Permissions').some((p) => p.UserID === carolId)).toBe(false);
        expect(getTableRows(mutTables, 'MJ: Conversation Details').filter((d) => d.ID !== 'c-r6-1')).toHaveLength(0);
      }
    } finally {
      tokenSpy.mockRestore();
    }
  });
});
