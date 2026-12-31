import { AllowInMemoryAccountSyncLeaseForTestProvider } from '../engine/inbox-account-sync-lease.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  DatabaseProviderBase,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionInfo,
  Metadata,
  RunView,
  type IMetadataProvider,
  type RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  BuildLocalJsonSourceCapabilities,
  ClearNoCachePendingOutboundPayload,
  GmailOAuthInboxProvider,
  INBOX_HMAC_SECRET_ENV,
  InboxAIService,
  InboxGraphContributor,
  InboxListChannelsServerOperation,
  InboxSemanticVectorService,
  InboxService,
  IsInboxNoCachePolicy,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  MJInboxThreadEntityServer,
  OutlookGraphInboxProvider,
  PersistNormalizedSyncItems,
  ResolveAccountEffectiveCachePolicy,
  ResolveAccountsEffectiveCachePolicies,
  ResolveEffectiveInboxCachePolicy,
  ScrubNoCacheMetadataJsonString,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChatInboxProvider,
  type BaseInboxChannelProvider,
  type InboxChannelProviderContext,
  type InboxPromptExecutor,
} from '../index.js';

type SemanticConfigureOptions = Parameters<InboxSemanticVectorService['Configure']>[0];
type InboxVectorDbParam = NonNullable<SemanticConfigureOptions['VectorDB']>;
type InboxVectorEmbedderParam = NonNullable<SemanticConfigureOptions['Embedder']>;

interface TestMetadataProvider extends IMetadataProvider {
  RunView: ReturnType<typeof vi.fn>;
}

const TEST_HMAC_SECRET = 'nocache-test-hmac-secret-at-least-32-bytes-long!!';
const ALICE_ID = '11111111-1111-4111-8111-111111111101';
const BOB_ID = '11111111-1111-4111-8111-111111111102';
const AGENT_ID = '22222222-2222-4222-8222-222222222201';
const CH_COLLAB_ID = '40000000-0000-4000-8000-000000000001';
const CH_OUTLOOK_ID = '40000000-0000-4000-8000-000000000002';
const ACCT_COLLAB_ALICE_ID = '50000000-0000-4000-8000-000000000001';
const ACCT_COLLAB_BOB_ID = '50000000-0000-4000-8000-000000000002';
const ACCT_OUTLOOK_ALICE_ID = '50000000-0000-4000-8000-000000000003';
const CONV_SHARED_ID = '60000000-0000-4000-8000-000000000001';
const CONV_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const ROLE_STANDARD_ID = '90000000-0000-4000-8000-000000000001';
const ROLE_RESTRICTED_ID = '90000000-0000-4000-8000-000000000002';
const ENTITY_MEMBERS_ID = 'a0000000-0000-4000-8000-000000000001';
const THR_NOCACHE_ID = '70000000-0000-4000-8000-000000000001';
const THR_CACHED_ID = '70000000-0000-4000-8000-000000000002';
const MSG_NOCACHE_ID = '80000000-0000-4000-8000-000000000001';
const MSG_CACHED_ID = '80000000-0000-4000-8000-000000000002';

interface MockRow {
  [key: string]: unknown;
  ID?: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  GetAll?: () => Record<string, unknown>;
  LoadFromData?: (data: Record<string, unknown>) => Promise<boolean>;
  LatestResult?: { CompleteMessage: string };
}

function makeEntityInfo(
  id: string,
  name: string,
  fieldNames: string[],
  options?: { DenyBodyReadForRoleId?: string },
): EntityInfo {
  const fields = fieldNames.map((fn, idx) => {
    const fi = new EntityFieldInfo({
      ID: `${id}-f-${idx}`,
      EntityID: id,
      Name: fn,
      Type: fn === 'ID' ? 'uniqueidentifier' : 'nvarchar',
      IsPrimaryKey: fn === 'ID',
      AllowsNull: fn !== 'ID',
      Sequence: idx + 1,
    });
    return fi;
  });

  const permissions = [
    new EntityPermissionInfo({
      ID: `${id}-p-std`,
      EntityID: id,
      RoleID: ROLE_STANDARD_ID,
      CanCreate: true,
      CanRead: true,
      CanUpdate: true,
      CanDelete: true,
    }),
    new EntityPermissionInfo({
      ID: `${id}-p-res`,
      EntityID: id,
      RoleID: ROLE_RESTRICTED_ID,
      CanCreate: true,
      CanRead: true,
      CanUpdate: true,
      CanDelete: true,
    }),
  ];

  const ent = new EntityInfo({
    ID: id,
    Name: name,
    BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
    BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
  });
  Object.defineProperty(ent, 'Fields', { value: fields, configurable: true });
  Object.defineProperty(ent, 'Permissions', { value: permissions, configurable: true });
  ent.CheckPermissions = () => true;

  if (options?.DenyBodyReadForRoleId) {
    const denyRole = options.DenyBodyReadForRoleId.toLowerCase();
    Object.defineProperty(ent, 'FieldLevelSecurityApplies', { value: true, configurable: true });
    ent.GetDeniedReadFields = (user: UserInfo): Set<string> => {
      const hasRole = (user.UserRoles ?? []).some((r) => r.RoleID?.toLowerCase() === denyRole);
      return hasRole ? new Set<string>(['bodyplaintext', 'bodyhtml']) : new Set<string>();
    };
  }

  return ent;
}

function makeUser(
  provider: IMetadataProvider,
  id: string,
  name: string,
  email: string,
  roleId = ROLE_STANDARD_ID,
): UserInfo {
  return new UserInfo(provider, {
    ID: id,
    Name: name,
    Email: email,
    Type: 'User',
    IsActive: true,
    UserRoles: [{ RoleID: roleId, Role: roleId === ROLE_RESTRICTED_ID ? 'Restricted' : 'Standard' }],
  });
}

function matchesSqlLikePattern(rawValue: unknown, rawPattern: string, escapeChar?: string): boolean {
  const value = typeof rawValue === 'string' ? rawValue.toLowerCase() : '';
  const pattern = rawPattern.toLowerCase();
  let regexSrc = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (escapeChar && ch === escapeChar && i + 1 < pattern.length) {
      const next = pattern[++i]!;
      regexSrc += next.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (ch === '%') {
      regexSrc += '[\\s\\S]*';
    } else if (ch === '_') {
      regexSrc += '[\\s\\S]';
    } else {
      regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  regexSrc += '$';
  return new RegExp(regexSrc, 'i').test(value);
}

function matchesSimpleFilter(row: MockRow, filter: string | undefined): boolean {
  if (!filter || !filter.trim()) return true;
  const trimmed = filter.trim();

  // Extract guarded (Col LIKE '...' [ESCAPE 'x'] AND AccountID [NOT] IN (...)) clauses first,
  // then evaluate every LIKE predicate independently with accurate SQL LIKE + ESCAPE semantics.
  const guardedPredicateRe =
    /\(\s*(?:LOWER\s*\(\s*COALESCE\s*\(\s*(\w+)\s*,\s*''\s*\)\s*\)|(\w+))\s+LIKE\s+'((?:''|[^'])*)'(?:\s+ESCAPE\s+'([^'])')?\s+AND\s+AccountID\s+(NOT\s+)?IN\s*\(([^)]+)\)\s*\)/gi;
  const guardedPredicates: Array<{
    col: string;
    pattern: string;
    escapeChar?: string;
    negated: boolean;
    accounts: string[];
  }> = [];
  const withoutGuarded = trimmed.replace(
    guardedPredicateRe,
    (
      _full,
      colA: string | undefined,
      colB: string | undefined,
      pat: string,
      esc: string | undefined,
      notKeyword: string | undefined,
      acctRaw: string,
    ) => {
      guardedPredicates.push({
        col: (colA ?? colB)!,
        pattern: pat.replace(/''/g, "'"),
        escapeChar: esc,
        negated: Boolean(notKeyword),
        accounts: acctRaw.split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()),
      });
      return ' ';
    },
  );

  // Enforce top-level AccountID NOT IN (...)
  const topNotInRe = /AccountID\s+NOT\s+IN\s*\(([^)]+)\)/gi;
  let tni: RegExpExecArray | null;
  while ((tni = topNotInRe.exec(withoutGuarded)) !== null) {
    const excluded = tni[1]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
    if (excluded.includes(String(row['AccountID'] ?? '').toLowerCase())) {
      return false;
    }
  }

  // Extract all remaining unguarded LIKE predicates independently
  const plainLikeRe =
    /(?:LOWER\s*\(\s*COALESCE\s*\(\s*(\w+)\s*,\s*''\s*\)\s*\)|(\w+))\s+LIKE\s+'((?:''|[^'])*)'(?:\s+ESCAPE\s+'([^'])')?/gi;
  const plainPredicates: Array<{ col: string; pattern: string; escapeChar?: string }> = [];
  const strippedLikes = withoutGuarded.replace(
    plainLikeRe,
    (_full, colA: string | undefined, colB: string | undefined, pat: string, esc: string | undefined) => {
      plainPredicates.push({
        col: (colA ?? colB)!,
        pattern: pat.replace(/''/g, "'"),
        escapeChar: esc,
      });
      return ' ';
    },
  );

  if (guardedPredicates.length > 0 || plainPredicates.length > 0) {
    const rowAcct = String(row['AccountID'] ?? '').toLowerCase();
    const guardedHit = guardedPredicates.some((p) => {
      const acctMatch = p.negated ? !p.accounts.includes(rowAcct) : p.accounts.includes(rowAcct);
      return acctMatch && matchesSqlLikePattern(row[p.col], p.pattern, p.escapeChar);
    });
    const plainHit = plainPredicates.some((p) => matchesSqlLikePattern(row[p.col], p.pattern, p.escapeChar));
    const orIdInMatch = strippedLikes.match(/OR\s+ID\s+IN\s*\(([^)]+)\)/i);
    const idInMatched = orIdInMatch
      ? orIdInMatch[1]!
          .split(',')
          .map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase())
          .includes(String(row['ID'] ?? '').toLowerCase())
      : false;
    if (!guardedHit && !plainHit && !idInMatched) {
      return false;
    }
  }

  const strippedParens = strippedLikes
    .replace(/AccountID\s+NOT\s+IN\s*\([^)]+\)/gi, '')
    .replace(/OR\s+ID\s+IN\s*\([^)]+\)/gi, '');

  // Handle parenthesized (FieldA IS NOT NULL OR FieldB IS NOT NULL)
  const orNotNullRe = /\(\s*([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NOT\s+NULL\s+OR\s+([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NOT\s+NULL\s*\)/gi;
  let onn: RegExpExecArray | null;
  let strippedOrNotNull = strippedParens;
  while ((onn = orNotNullRe.exec(strippedParens)) !== null) {
    const fieldA = onn[1]!;
    const fieldB = onn[2]!;
    if (row[fieldA] == null && row[fieldB] == null) {
      return false;
    }
    strippedOrNotNull = strippedOrNotNull.replace(onn[0]!, ' ');
  }

  // Check top-level equality filters like Field = 'val' or Field = 1 / 0
  const eqRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'([^']*)'|(\d+))/g;
  let m: RegExpExecArray | null;
  while ((m = eqRe.exec(strippedOrNotNull)) !== null) {
    const field = m[1]!;
    if (field.toUpperCase() === 'ESCAPE') continue;
    const expectedStr = m[2];
    const expectedNum = m[3];
    const actual = row[field];
    if (expectedStr !== undefined) {
      if (String(actual ?? '').toLowerCase() !== expectedStr.toLowerCase()) return false;
    } else if (expectedNum !== undefined) {
      const boolExpected = expectedNum === '1';
      if (typeof actual === 'boolean') {
        if (actual !== boolExpected) return false;
      } else if (Number(actual ?? 0) !== Number(expectedNum)) {
        return false;
      }
    }
  }

  // Check Field IN ('a', 'b')
  const inRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s+IN\s*\(([^)]+)\)/gi;
  let im: RegExpExecArray | null;
  while ((im = inRe.exec(strippedOrNotNull)) !== null) {
    const before = strippedOrNotNull.slice(Math.max(0, im.index - 5), im.index).toUpperCase();
    if (before.includes('NOT')) continue;
    const field = im[1]!;
    const allowed = im[2]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
    if (!allowed.includes(String(row[field] ?? '').toLowerCase())) return false;
  }

  // Check Field IS NOT NULL
  const isNotNullRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NOT\s+NULL\b/gi;
  let nnm: RegExpExecArray | null;
  while ((nnm = isNotNullRe.exec(strippedOrNotNull)) !== null) {
    const field = nnm[1]!;
    if (row[field] == null) return false;
  }

  // Check Field IS NULL
  const isNullRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s+IS\s+NULL\b/gi;
  let nm: RegExpExecArray | null;
  while ((nm = isNullRe.exec(strippedOrNotNull)) !== null) {
    const field = nm[1]!;
    if (row[field] != null) return false;
  }

  return true;
}

function createInMemoryProvider(
  tables: Record<string, MockRow[]>,
  options?: {
    DenyBodyReadForRoleId?: string;
    OnSave?: (entityName: string, row: MockRow) => boolean | void;
    OnRunView?: (params: RunViewParams) => { Success: false; ErrorMessage: string } | undefined;
    OmitEntities?: ReadonlyArray<string>;
  },
): TestMetadataProvider {
  const omitSet = new Set((options?.OmitEntities ?? []).map((n) => n.toLowerCase()));
  const allEntities: EntityInfo[] = [
    makeEntityInfo('e-ch-types', 'MJ: Inbox Channel Types', ['ID', 'Name', 'DisplayName', 'DriverClass', 'Category', 'CapabilitiesJSON', 'IsActive']),
    makeEntityInfo('e-accts', 'MJ: Inbox Accounts', ['ID', 'ChannelTypeID', 'OwnerUserID', 'AccountScope', 'DisplayLabel', 'AddressOrHandle', 'SyncPolicyJSON', 'SyncCursorJSON', 'HealthStatus', 'IsActive', 'LastSyncedAt']),
    makeEntityInfo('e-threads', 'MJ: Inbox Threads', ['ID', 'AccountID', 'OwnerUserID', 'ProviderThreadID', 'Subject', 'Snippet', 'TriageSummary', 'TriagePriority', 'TriageCategoryID', 'Status', 'IsRead', 'IsArchived', 'IsStarred', 'NeedsReply', 'UnreadCount', 'MessageCount', 'IsExternalAudience', 'ExternalParticipantsJSON', 'LastMessageAt', 'DeletionState', 'PromotionState']),
    makeEntityInfo(
      'e-msgs',
      'MJ: Inbox Messages',
      ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'ProviderMessageID', 'Direction', 'MessageKind', 'AuthoredBy', 'SourceChannelKind', 'SenderName', 'SenderAddress', 'RecipientsJSON', 'Subject', 'BodyPlainText', 'BodyHTML', 'AttachmentsJSON', 'CanonicalDigest', 'AudienceHash', 'SentAt', 'ReceivedAt', 'IsRead', 'IsDraft', 'OutboxState', 'OutboxError', 'OutboxSendsAt', 'MetadataJSON', 'ApprovalRequestID', 'AgentID', 'SendAuthorizedByUserID', 'UndoDeadlineAt', 'DispatchedAt', 'GovernanceDecisionJSON', '__mj_CreatedAt'],
      { DenyBodyReadForRoleId: options?.DenyBodyReadForRoleId },
    ),
    makeEntityInfo('e-links', 'MJ: Inbox Entity Links', ['ID', 'ThreadID', 'MessageID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'TargetDisplayName', 'State', 'ResolverID', 'ResolvedForUserID', 'TextQuoteAnchorJSON']),
    makeEntityInfo('e-policies', 'MJ: Inbox Governance Policies', ['ID', 'Scope', 'OwnerUserID', 'PolicyJSON', 'IsActive']),
    makeEntityInfo('e-rules', 'MJ: Inbox Rules', ['ID', 'OwnerUserID', 'Name', 'Priority', 'ConditionsJSON', 'ActionsJSON', 'IsActive', 'Scope']),
    makeEntityInfo('e-resolvers', 'MJ: Inbox Entity Resolvers', ['ID', 'Name', 'DriverClass', 'Priority', 'ConfigurationJSON', 'IsEnabled']),
    makeEntityInfo('e-sinks', 'MJ: Inbox Promotion Sinks', ['ID', 'Name', 'DriverClass', 'IsActive']),
    makeEntityInfo('e-ext', 'MJ: Inbox Agent Extensions', ['ID', 'DriverClass', 'Priority', 'IsEnabled']),
    makeEntityInfo('e-cats', 'MJ: Inbox Categories', ['ID', 'Name', 'OwnerUserID', 'IsActive']),
    makeEntityInfo('e-req', 'MJ: AI Agent Requests', ['ID', 'AgentID', 'RequestForUserID', 'ResponseByUserID', 'Status', 'Priority', 'Request', 'ResponseSchema', 'Comments', 'ExpiresAt', 'RespondedAt', 'Response', 'ResponseData']),
    makeEntityInfo('e-conv', 'MJ: Conversations', ['ID', 'UserID', 'Name', 'IsArchived', 'ApplicationScope', 'ApplicationID', '__mj_UpdatedAt']),
    makeEntityInfo('e-convd', 'MJ: Conversation Details', ['ID', 'ConversationID', 'Role', 'UserID', 'Message', 'HiddenToUser', 'Status', '__mj_CreatedAt', '__mj_UpdatedAt']),
    makeEntityInfo('e-rp', 'MJ: Resource Permissions', ['ID', 'ResourceTypeID', 'ResourceRecordID', 'UserID', 'Type', 'Status', 'PermissionLevel']),
    makeEntityInfo('e-users', 'MJ: Users', ['ID', 'Name', 'Email', 'IsActive']),
    makeEntityInfo('e-tags', 'MJ: Tags', ['ID', 'Name', 'DisplayName']),
    makeEntityInfo('e-tagged', 'MJ: Tagged Items', ['ID', 'EntityID', 'RecordID', 'TagID']),
    makeEntityInfo('e-settings', 'MJ: User Settings', ['ID', 'UserID', 'Setting', 'Value']),
    makeEntityInfo('e-sys-settings', 'MJ: Settings', ['ID', 'Name', 'Value']),
    makeEntityInfo('e-agents', 'MJ: AI Agents', ['ID', 'Name', 'Status']),
    makeEntityInfo('e-agent-bind', 'MJ: AI Agent Inbox Accounts', ['ID', 'AgentID', 'InboxAccountID', 'IsActive']),
    makeEntityInfo(ENTITY_MEMBERS_ID, 'Members', ['ID', 'Name', 'Email']),
  ];
  const entities = allEntities.filter((e) => !omitSet.has(e.Name.toLowerCase()));

  let nextId = 1;
  const wrapRow = (entityName: string, backing: MockRow, detached = false): MockRow => {
    const obj: MockRow = backing;
    if (!obj.LatestResult) obj.LatestResult = { CompleteMessage: '' };
    Object.defineProperty(obj, 'PrimaryKey', {
      get: () => new CompositeKey([{ FieldName: 'ID', Value: obj.ID ?? '' }]),
      configurable: true,
      enumerable: false,
    });
    obj.GetAll = () => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v !== 'function' && k !== 'LatestResult' && k !== 'PrimaryKey') {
          out[k] = v;
        }
      }
      return out;
    };
    obj.CheckPermissions = () => true;
    obj.Load = async (id: string) => {
      const found = (tables[entityName] ?? []).find(
        (r) => String(r.ID ?? '').toLowerCase() === String(id).toLowerCase(),
      );
      if (!found) return false;
      await obj.LoadFromData?.(found.GetAll ? found.GetAll() : { ...found });
      return true;
    };
    obj.InnerLoad = async (key: CompositeKey) => {
      const idVal = key.KeyValuePairs.find((kv) => kv.FieldName === 'ID')?.Value;
      return (obj.Load as (id: string) => Promise<boolean>)(String(idVal ?? ''));
    };
    obj.LoadFromData = async (data: Record<string, unknown>) => {
      for (const key of Object.keys(obj)) {
        if (typeof obj[key] !== 'function' && key !== 'LatestResult') {
          delete obj[key];
        }
      }
      Object.assign(obj, data);
      return true;
    };
    obj.Save = async () => {
      if (detached) return true;
      const hookResult = options?.OnSave?.(entityName, obj);
      if (hookResult === false) {
        obj.LatestResult = { CompleteMessage: `Simulated save failure on ${entityName}` };
        return false;
      }
      if (!obj.ID) {
        obj.ID = `99999999-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;
      }
      tables[entityName] = tables[entityName] ?? [];
      const idx = tables[entityName]!.findIndex(
        (r) => String(r.ID ?? '').toLowerCase() === String(obj.ID ?? '').toLowerCase(),
      );
      if (idx >= 0) {
        tables[entityName]![idx] = obj;
      } else {
        tables[entityName]!.push(obj);
      }
      return true;
    };
    obj.Delete = async () => {
      const list = tables[entityName] ?? [];
      const idx = list.findIndex(
        (r) => String(r.ID ?? '').toLowerCase() === String(obj.ID ?? '').toLowerCase(),
      );
      if (idx >= 0) list.splice(idx, 1);
      return true;
    };
    return obj;
  };

  for (const [entName, rows] of Object.entries(tables)) {
    for (const row of rows) {
      wrapRow(entName, row, false);
    }
  }

  const runViewMock = vi.fn(async (params: RunViewParams) => {
    const failOverride = options?.OnRunView?.(params);
    if (failOverride) {
      return {
        Success: false,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: failOverride.ErrorMessage,
      };
    }
    const filterStr = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined;
    const rows = params.EntityName ? (tables[params.EntityName] ?? []) : [];
    if (params.EntityName) {
      for (const row of rows) {
        if (!row.GetAll) {
          wrapRow(params.EntityName, row, false);
        }
      }
    }
    const matched = rows.filter((r: MockRow) => matchesSimpleFilter(r, filterStr));
    const limited = params.MaxRows && params.MaxRows > 0 ? matched.slice(0, params.MaxRows) : matched;
    return {
      Success: true,
      Results: limited,
      RowCount: limited.length,
      TotalRowCount: matched.length,
      ExecutionTime: 1,
      ErrorMessage: '',
    };
  });

  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
    RunView: runViewMock,
    GetEntityObject: vi.fn(async (entityName: string) => {
      const fresh: MockRow = {};
      return wrapRow(entityName, fresh, false) as unknown as BaseEntity;
    }),
  } as unknown as TestMetadataProvider;

  AllowInMemoryAccountSyncLeaseForTestProvider(provider);
  return provider;
}

function createMockPromptRunner(onExecute: (params: AIPromptParams) => void): () => InboxPromptExecutor {
  const executor: InboxPromptExecutor = {
    ExecutePrompt: async <T,>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
      onExecute(params);
      return {
        success: false,
        status: 'Failed',
        errorMessage: 'Mock prompt executor invoked',
        rawResult: '',
        validationAttempts: [],
        executionTimeMS: 0,
        chatResult: undefined as unknown as AIPromptRunResult<T>['chatResult'],
      };
    },
  };
  return () => executor;
}

describe('Unified Inbox CachePolicy: NoCache fail-closed enforcement', () => {
  beforeEach(() => {
    vi.stubEnv(INBOX_HMAC_SECRET_ENV, TEST_HMAC_SECRET);
    ClearNoCachePendingOutboundPayload();
  });

  afterEach(() => {
    ClearNoCachePendingOutboundPayload();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('T1: ResolveEffectiveInboxCachePolicy and ResolveAccountEffectiveCachePolicy require affirmative EncryptedBodyCache and fail closed on absent/malformed declarations (H1)', async () => {
    const collabDriver = new MJCollaborationInboxProvider();
    const outlookDriver = new OutlookGraphInboxProvider();
    const localDriver = new LocalJsonMultiSourceInboxProvider();

    // 1. NoCache driver ALWAYS wins — even if DB CapabilitiesJSON is tampered to EncryptedBodyCache!
    expect(
      ResolveEffectiveInboxCachePolicy({
        Driver: collabDriver,
        ChannelType: {
          DriverClass: 'MJCollaboration',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
        },
      }),
    ).toBe('NoCache');

    // 2. Cached drivers require an AFFIRMATIVE CapabilitiesJSON.CachePolicy === 'EncryptedBodyCache' (H1)
    expect(
      ResolveEffectiveInboxCachePolicy({
        Driver: outlookDriver,
        ChannelType: {
          DriverClass: 'OutlookGraph',
          CapabilitiesJSON: JSON.stringify({ Shape: 'Mail', CachePolicy: 'EncryptedBodyCache' }),
        },
      }),
    ).toBe('EncryptedBodyCache');
    expect(
      ResolveEffectiveInboxCachePolicy({
        Driver: outlookDriver,
        ChannelType: {
          DriverClass: 'OutlookGraph',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }),
        },
      }),
    ).toBe('NoCache');

    // Missing, null, empty, whitespace, or omitted CachePolicy MUST fail closed to NoCache!
    const missingOrOmittedValues: ReadonlyArray<string | null> = [null, '', '   ', '{}', '{"Shape":"Mail"}'];
    for (const missingOrOmitted of missingOrOmittedValues) {
      expect(
        ResolveEffectiveInboxCachePolicy({
          Driver: outlookDriver,
          ChannelType: {
            DriverClass: 'OutlookGraph',
            CapabilitiesJSON: missingOrOmitted,
          },
        }),
      ).toBe('NoCache');
    }

    expect(
      ResolveEffectiveInboxCachePolicy({
        Driver: localDriver,
        ChannelType: {
          DriverClass: 'LocalJsonMultiSource',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
        },
      }),
    ).toBe('EncryptedBodyCache');
    expect(
      ResolveEffectiveInboxCachePolicy({
        Driver: localDriver,
        ChannelType: {
          DriverClass: 'LocalJsonMultiSource',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }),
        },
      }),
    ).toBe('NoCache');

    // 3. Unknown driver, null/missing inputs, malformed JSON, and unrecognized values ALL fail closed to NoCache!
    expect(
      ResolveEffectiveInboxCachePolicy({
        ChannelType: { DriverClass: 'UnregisteredGhostDriver', CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
      }),
    ).toBe('NoCache');
    expect(ResolveEffectiveInboxCachePolicy({ ChannelType: null, Driver: null })).toBe('NoCache');
    for (const badJson of ['{broken', '[]', 'null', '"NoCache"', '{"CachePolicy":"FullCache"}', '{"CachePolicy":""}', '{"CachePolicy":123}']) {
      expect(
        ResolveEffectiveInboxCachePolicy({
          Driver: outlookDriver,
          ChannelType: { DriverClass: 'OutlookGraph', CapabilitiesJSON: badJson },
        }),
      ).toBe('NoCache');
    }
    expect(IsInboxNoCachePolicy('NoCache')).toBe(true);
    expect(IsInboxNoCachePolicy(undefined)).toBe(true);
    expect(IsInboxNoCachePolicy(null)).toBe(true);
    expect(IsInboxNoCachePolicy('EncryptedBodyCache')).toBe(false);

    // 4. ResolveAccountEffectiveCachePolicy fails closed on missing account / channel type
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        {
          ID: CH_COLLAB_ID,
          Name: 'MJCollaboration',
          DisplayName: 'MJ Collaboration',
          DriverClass: 'MJCollaboration',
          Category: 'First Party',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
          IsActive: true,
        },
        {
          ID: CH_OUTLOOK_ID,
          Name: 'OutlookGraph',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'First Party',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, IsActive: true },
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, IsActive: true },
      ],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');

    expect(await ResolveAccountEffectiveCachePolicy(provider, alice, ACCT_COLLAB_ALICE_ID)).toBe('NoCache');
    expect(await ResolveAccountEffectiveCachePolicy(provider, alice, ACCT_OUTLOOK_ALICE_ID)).toBe('NoCache');
    expect(await ResolveAccountEffectiveCachePolicy(provider, alice, '00000000-0000-4000-8000-000000000000')).toBe('NoCache');
    expect(await ResolveAccountEffectiveCachePolicy(null, alice, ACCT_OUTLOOK_ALICE_ID)).toBe('NoCache');

    // 5. InboxListChannelsServerOperation preserves DB-tightened NoCache over driver default EncryptedBodyCache
    const listChannelsOp = new InboxListChannelsServerOperation();
    const listRes = await listChannelsOp.ExecuteServer(
      {},
      { provider, user: alice, emitProgress: () => undefined },
    );
    expect(listRes.Success).toBe(true);
    const channelTypes = JSON.parse(listRes.Output?.ChannelTypesJSON ?? '[]') as Array<{
      DriverClass?: string;
      CapabilitiesJSON?: string;
    }>;
    const outlookCh = channelTypes.find((c) => c.DriverClass === 'OutlookGraph');
    const collabCh = channelTypes.find((c) => c.DriverClass === 'MJCollaboration');
    expect(JSON.parse(outlookCh?.CapabilitiesJSON ?? '{}').CachePolicy).toBe('NoCache');
    expect(JSON.parse(collabCh?.CapabilitiesJSON ?? '{}').CachePolicy).toBe('NoCache');
  });

  it('T2: NoCache sync persists null body/html/digest/snippet on INSERT and scrubs pre-existing stale cached fields (including metadata-only) on UPDATE (H4)', async () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-1', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ EnableAITriage: true, InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Alice Collab', AddressOrHandle: 'alice@example.org', IsActive: true },
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'Board Prep', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-1', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-1', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: BOB_ID, Message: 'TOP_SECRET_INSERT_BODY_991', HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');
    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

    // (a) Fresh INSERT via MJCollaboration sync MUST write null for body/html/digest/snippet
    const sync1 = await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    expect(sync1.Success).toBe(true);
    expect(sync1.SyncedMessages).toBe(1);
    const insertedThr = tables['MJ: Inbox Threads']![0]!;
    const insertedMsg = tables['MJ: Inbox Messages']![0]!;
    expect(insertedThr['Snippet']).toBeNull();
    expect(insertedMsg['BodyPlainText']).toBeNull();
    expect(insertedMsg['BodyHTML'] ?? null).toBeNull();
    expect(insertedMsg['CanonicalDigest']).toBeNull();

    // (b) Inject stale cached body + thread fields and re-sync -> UPDATE MUST scrub every single one to null!
    insertedThr['Snippet'] = 'STALE_LEAKED_SNIPPET';
    insertedThr['TriageSummary'] = 'STALE_LEAKED_TRIAGE_SUMMARY';
    insertedMsg['BodyPlainText'] = 'STALE_LEAKED_PLAIN_BODY';
    insertedMsg['BodyHTML'] = '<p>STALE_LEAKED_HTML_BODY</p>';
    insertedMsg['CanonicalDigest'] = 'stale-hmac-digest';
    insertedMsg['MetadataJSON'] = JSON.stringify({
      bodyPreview: 'STALE_META_PREVIEW',
      snippet: 'STALE_META_SNIPPET',
      attachments: [{ AttachmentID: 'att-1', FileName: 'brief.pdf', ExtractedText: 'STALE_ATTACHMENT_EXTRACTED_TEXT' }],
      keepSafeKey: 'preserved',
    });

    const sync2 = await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    expect(sync2.Success).toBe(true);
    expect(insertedMsg['BodyPlainText']).toBeNull();
    expect(insertedMsg['BodyHTML']).toBeNull();
    expect(insertedMsg['CanonicalDigest']).toBeNull();
    expect(insertedThr['Snippet']).toBeNull();
    expect(insertedThr['TriageSummary']).toBeNull();
    const cleanedMeta = JSON.parse(String(insertedMsg['MetadataJSON'] ?? '{}')) as Record<string, unknown>;
    expect(cleanedMeta['bodyPreview']).toBeUndefined();
    expect(cleanedMeta['snippet']).toBeUndefined();
    expect(cleanedMeta['keepSafeKey']).toBe('preserved');
    expect(JSON.stringify(cleanedMeta)).not.toContain('STALE_ATTACHMENT_EXTRACTED_TEXT');

    // (b2) H4: Metadata-ONLY stale preview on already-null body row MUST STILL trigger MJCollaboration scrub on re-sync!
    insertedMsg['MetadataJSON'] = JSON.stringify({ bodyPreview: 'METADATA_ONLY_LEAK_441', keepSafeKey: 'preserved' });
    const sync3 = await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    expect(sync3.Success).toBe(true);
    expect(String(insertedMsg['MetadataJSON'] ?? '')).not.toContain('METADATA_ONLY_LEAK_441');

    // (c) Direct PersistNormalizedSyncItems on a cached driver tightened to NoCache via DB CapabilitiesJSON
    const tightenedCtx: InboxChannelProviderContext = {
      Provider: provider,
      Principal: { UserID: ALICE_ID, ContextUser: alice, IsSystem: false },
      ChannelType: tables['MJ: Inbox Channel Types']![1] as unknown as MJInboxChannelTypeEntity,
      Account: tables['MJ: Inbox Accounts']![1] as unknown as MJInboxAccountEntity,
      ChannelDriver: new OutlookGraphInboxProvider(),
      HmacSecret: TEST_HMAC_SECRET,
      InternalDomains: ['example.org'],
    };
    const tightenedRes = await PersistNormalizedSyncItems(
      tightenedCtx,
      [
        {
          ProviderThreadID: 'out-thr-tight',
          ProviderMessageID: 'out-msg-tight',
          Direction: 'Inbound',
          SenderName: 'External',
          SenderAddress: 'ext@partner.org',
          Recipients: [{ Address: 'alice@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Tightened Outlook Subject',
          BodyPlainText: 'CONFIDENTIAL_TIGHTENED_BODY',
          BodyHTML: '<p>CONFIDENTIAL_TIGHTENED_HTML</p>',
          ExtraMetadata: { bodyPreview: 'CONFIDENTIAL_META_PREVIEW', snippet: 'CONFIDENTIAL_META_SNIPPET' },
          ReceivedAt: now,
          SentAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.tightenedNoCache',
    );
    expect(tightenedRes.SyncedMessages).toBe(1);
    const tightenedMsg = tables['MJ: Inbox Messages']!.find((m) => m['ProviderMessageID'] === 'out-msg-tight')!;
    const tightenedThr = tables['MJ: Inbox Threads']!.find((t) => t['ProviderThreadID'] === 'out-thr-tight')!;
    expect(tightenedMsg['BodyPlainText']).toBeNull();
    expect(tightenedMsg['BodyHTML']).toBeNull();
    expect(tightenedMsg['CanonicalDigest']).toBeNull();
    expect(tightenedThr['Snippet']).toBeNull();
    expect(String(tightenedMsg['MetadataJSON'] ?? '')).not.toContain('CONFIDENTIAL_META');
  });

  it('T3: NoCache approval requests keep zero DB body at rest (H2), omit previews, enforce live reply-source tampering detection (M9), fail closed on restart expiry, and refuse NoCache draft persistence while cached channels preserve previews', async () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const SECRET_REPLY_BODY = 'SECRET_NOCACHE_AGENT_REPLY_PAYLOAD_8842';
    const SECRET_CANCEL_BODY = 'SECRET_NOCACHE_CANCELLED_PAYLOAD_7711';
    const SECRET_TAMPER_BODY = 'SECRET_NOCACHE_SOURCE_TAMPER_6633';
    const SECRET_RESTART_BODY = 'SECRET_NOCACHE_RESTART_EXPIRY_5544';
    const CACHED_OUTBOUND_BODY = 'NORMAL_CACHED_OUTLOOK_PREVIEW_5521';
    const CACHED_SOURCE_BODY = 'NORMAL_CACHED_INBOUND_SOURCE_4410';

    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        {
          ID: 'pol-1',
          Scope: 'Org Default',
          OwnerUserID: null,
          PolicyJSON: JSON.stringify({
            RequireApprovalForAgentSend: true,
            RequireApprovalForExternalSend: false,
            AllowAgentDrafting: true,
            UndoWindowSeconds: 10,
            InternalDomains: ['example.org'],
          }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Alice Collab', AddressOrHandle: 'alice@example.org', IsActive: true },
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: AI Agent Inbox Accounts': [
        { ID: 'bind-1', AgentID: AGENT_ID, InboxAccountID: ACCT_COLLAB_ALICE_ID, IsActive: true },
        { ID: 'bind-2', AgentID: AGENT_ID, InboxAccountID: ACCT_OUTLOOK_ALICE_ID, IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'Private Board Sync', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-1', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-src-1', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: BOB_ID, Message: 'SENSITIVE_COLLAB_SOURCE_MSG', HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-outlook-1', AccountID: ACCT_OUTLOOK_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: 'out-thr-1', Subject: 'Cached Subject', Snippet: CACHED_SOURCE_BODY, Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': [
        { ID: 'msg-outlook-src', ThreadID: 'thr-outlook-1', AccountID: ACCT_OUTLOOK_ALICE_ID, OwnerUserID: ALICE_ID, ProviderMessageID: 'out-msg-1', Direction: 'Inbound', MessageKind: 'Original', SenderName: 'Bob', SenderAddress: 'bob@example.org', RecipientsJSON: JSON.stringify([{ Address: 'alice@example.org', Role: 'To', IsExternal: false }]), Subject: 'Cached Subject', BodyPlainText: CACHED_SOURCE_BODY, CanonicalDigest: null, IsDraft: false, OutboxState: 'None', ReceivedAt: now },
      ],
      'MJ: AI Agent Requests': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');
    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

    await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    const collabThread = tables['MJ: Inbox Threads']!.find((t) => t['AccountID'] === ACCT_COLLAB_ALICE_ID)!;

    // 0. H2: DraftReply with direct BodyPlainText + PersistDraft: true MUST be refused on NoCache (zero DB row saved!)
    const msgCountBeforeDraft = tables['MJ: Inbox Messages']!.length;
    const directDraft = await svc.DraftReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      BodyPlainText: 'DIRECT_BODY_MUST_NOT_PERSIST',
      PersistDraft: true,
    });
    expect(directDraft.Success).toBe(false);
    expect(directDraft.ErrorCode).toBe('DRAFT_BLOCKED');
    expect(tables['MJ: Inbox Messages']!.length).toBe(msgCountBeforeDraft);

    // 1. Agent reply on NoCache thread -> Pending Approval row ALREADY has null body/html/digest at rest (H2)!
    const agentReply = await svc.SendOrReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      MessageKind: 'Reply',
      Subject: 'Re: Private Board Sync',
      BodyPlainText: SECRET_REPLY_BODY,
      TrustedAgentID: AGENT_ID,
    });
    expect(agentReply.Success).toBe(true);
    expect(agentReply.OutboxState).toBe('Pending Approval');
    expect(agentReply.ApprovalRequestID).toBeTruthy();

    const pendingNoCacheMsg = tables['MJ: Inbox Messages']!.find((m) => m['ID'] === agentReply.MessageID)!;
    expect(pendingNoCacheMsg['BodyPlainText']).toBeNull();
    expect(pendingNoCacheMsg['BodyHTML']).toBeNull();
    expect(pendingNoCacheMsg['CanonicalDigest']).toBeNull();

    const noCacheReq = tables['MJ: AI Agent Requests']!.find((r) => r['ID'] === agentReply.ApprovalRequestID)!;
    expect(noCacheReq).toBeDefined();
    const rawReqStr = String(noCacheReq['Request'] ?? '');
    expect(rawReqStr).not.toContain(SECRET_REPLY_BODY);
    expect(rawReqStr).not.toContain('SENSITIVE_COLLAB_SOURCE_MSG');
    expect(rawReqStr).toMatch(/\[approval-binding:[a-f0-9]+\]/i);
    const parsedNoCacheReq = JSON.parse(
      rawReqStr.replace(/\s*\[approval-binding:[a-f0-9]+\]\s*$/i, '').trim(),
    ) as Record<string, unknown>;
    expect(parsedNoCacheReq['CachePolicy']).toBe('NoCache');
    expect(parsedNoCacheReq['BodyPreview']).toBeUndefined();
    expect((parsedNoCacheReq['ReplySource'] as Record<string, unknown> | undefined)?.['BodyPreview']).toBeUndefined();
    expect((parsedNoCacheReq['ReplySource'] as Record<string, unknown> | undefined)?.['SenderAddress']).toBe('bob@example.org');

    // 2. Approving verifies HMAC + live reply source digest, dispatches to MJ: Conversation Details, and clears stale Thread TriageSummary too (H4)!
    collabThread['TriageSummary'] = 'STALE_TRIAGE_SUMMARY_BEFORE_DISPATCH';
    noCacheReq['Status'] = 'Approved';
    noCacheReq['ResponseByUserID'] = ALICE_ID;
    noCacheReq['RespondedAt'] = new Date();
    const approved = await svc.ProcessApprovedSendRequests(provider, alice);
    expect(approved.Errors).toEqual([]);
    expect(approved.SentCount).toBe(1);
    expect(tables['MJ: Conversation Details']!.some((d) => d['Message'] === SECRET_REPLY_BODY)).toBe(true);
    expect(pendingNoCacheMsg['OutboxState']).toBe('Sent');
    expect(pendingNoCacheMsg['BodyPlainText']).toBeNull();
    expect(pendingNoCacheMsg['BodyHTML'] ?? null).toBeNull();
    expect(pendingNoCacheMsg['CanonicalDigest']).toBeNull();
    expect(collabThread['Snippet']).toBeNull();
    expect(collabThread['TriageSummary']).toBeNull();

    // 3. Rejecting a NoCache approval cancels cleanly with zero body in DB
    const secondReply = await svc.SendOrReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      MessageKind: 'Reply',
      Subject: 'Re: Private Board Sync',
      BodyPlainText: SECRET_CANCEL_BODY,
      TrustedAgentID: AGENT_ID,
    });
    expect(secondReply.OutboxState).toBe('Pending Approval');
    const secondReq = tables['MJ: AI Agent Requests']!.find((r) => r['ID'] === secondReply.ApprovalRequestID)!;
    secondReq['Status'] = 'Rejected';
    const rejected = await svc.ProcessApprovedSendRequests(provider, alice);
    expect(rejected.Errors).toEqual([]);
    expect(rejected.CancelledCount).toBe(1);
    const cancelledMsg = tables['MJ: Inbox Messages']!.find((m) => m['ID'] === secondReply.MessageID)!;
    expect(cancelledMsg['OutboxState']).toBe('Cancelled');
    expect(cancelledMsg['BodyPlainText']).toBeNull();
    expect(cancelledMsg['BodyHTML'] ?? null).toBeNull();
    expect(cancelledMsg['CanonicalDigest']).toBeNull();

    // 4. M9: Mutating live MJ: Conversation Details source text between approval creation and processing MUST FAIL CLOSED!
    const thirdReply = await svc.SendOrReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      MessageKind: 'Reply',
      Subject: 'Re: Private Board Sync',
      BodyPlainText: SECRET_TAMPER_BODY,
      TrustedAgentID: AGENT_ID,
    });
    expect(thirdReply.OutboxState).toBe('Pending Approval');
    const thirdReq = tables['MJ: AI Agent Requests']!.find((r) => r['ID'] === thirdReply.ApprovalRequestID)!;
    thirdReq['Status'] = 'Approved';
    thirdReq['ResponseByUserID'] = ALICE_ID;
    // Tamper with the live reply-source detail (latest completed detail in conversation)
    const latestDetail = tables['MJ: Conversation Details']![tables['MJ: Conversation Details']!.length - 1]!;
    latestDetail['Message'] = 'TAMPERED_LIVE_SOURCE_AFTER_APPROVAL';
    const tamperedResult = await svc.ProcessApprovedSendRequests(provider, alice);
    expect(tamperedResult.SentCount).toBe(0);
    expect(tamperedResult.CancelledCount).toBe(1);
    expect(tamperedResult.Errors.some((e) => /source body digest changed/i.test(e))).toBe(true);
    expect(tables['MJ: Conversation Details']!.some((d) => d['Message'] === SECRET_TAMPER_BODY)).toBe(false);

    // 5. H2: Process restart / ephemeral payload expiry fails closed cleanly on approval processing!
    const fourthReply = await svc.SendOrReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      MessageKind: 'Reply',
      Subject: 'Re: Private Board Sync',
      BodyPlainText: SECRET_RESTART_BODY,
      TrustedAgentID: AGENT_ID,
    });
    expect(fourthReply.OutboxState).toBe('Pending Approval');
    ClearNoCachePendingOutboundPayload(fourthReply.MessageID!);
    const fourthReq = tables['MJ: AI Agent Requests']!.find((r) => r['ID'] === fourthReply.ApprovalRequestID)!;
    fourthReq['Status'] = 'Approved';
    fourthReq['ResponseByUserID'] = ALICE_ID;
    const expiredResult = await svc.ProcessApprovedSendRequests(provider, alice);
    expect(expiredResult.SentCount).toBe(0);
    expect(expiredResult.CancelledCount).toBe(1);
    expect(expiredResult.Errors.some((e) => /ephemeral memory|restarted|expired/i.test(e))).toBe(true);

    // 6. H2: Plain-draft fallback when TrustedAgentID is missing MUST be refused on NoCache (zero DB row saved!)
    const countBeforeFallback = tables['MJ: Inbox Messages']!.length;
    const noAgentReply = await svc.SendOrReply(provider, alice, {
      ThreadID: String(collabThread['ID']),
      MessageKind: 'Reply',
      Subject: 'Re: Private Board Sync',
      BodyPlainText: 'FALLBACK_DRAFT_MUST_NOT_SAVE',
      TrustedAgentRunID: 'run-missing-agent',
    });
    expect(noAgentReply.Success).toBe(false);
    expect(noAgentReply.MessageID).toBeUndefined();
    expect(tables['MJ: Inbox Messages']!.length).toBe(countBeforeFallback);

    // 7. H2: UpdateDraft with BodyPlainText and RevertFailedMessageToDraft MUST refuse NoCache rows!
    const updDraftRes = await svc.UpdateDraft(provider, alice, cancelledMsg['ID'] as string, {
      BodyPlainText: 'MUST_NOT_WRITE_DRAFT_BODY',
    });
    expect(updDraftRes.Success).toBe(false);
    expect(updDraftRes.ErrorMessage).toMatch(/NoCache/i);

    cancelledMsg['OutboxState'] = 'Failed';
    cancelledMsg['GovernanceDecisionJSON'] = JSON.stringify({ DispatchFailureKind: 'Definite' });
    const revertRes = await svc.RevertFailedMessageToDraft(provider, alice, cancelledMsg['ID'] as string);
    expect(revertRes.Success).toBe(false);
    expect(revertRes.ErrorMessage).toMatch(/NoCache/i);

    // 8. Contrast: Normal cached OutlookGraph channel STILL includes BodyPreview and ReplySource.BodyPreview!
    const cachedReply = await svc.SendOrReply(provider, alice, {
      ThreadID: 'thr-outlook-1',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
      Subject: 'Re: Cached Subject',
      BodyPlainText: CACHED_OUTBOUND_BODY,
      TrustedAgentID: AGENT_ID,
    });
    expect(cachedReply.Success).toBe(true);
    expect(cachedReply.OutboxState).toBe('Pending Approval');
    const cachedReq = tables['MJ: AI Agent Requests']!.find((r) => r['ID'] === cachedReply.ApprovalRequestID)!;
    const cachedJsonPart = String(cachedReq['Request'] ?? '')
      .replace(/\s*\[approval-binding:[a-f0-9]+\]\s*$/i, '')
      .trim();
    const parsedCachedReq = JSON.parse(cachedJsonPart || '{}') as Record<string, unknown>;
    expect(parsedCachedReq['BodyPreview']).toContain(CACHED_OUTBOUND_BODY);
    expect((parsedCachedReq['ReplySource'] as Record<string, unknown> | undefined)?.['BodyPreview']).toContain(
      CACHED_SOURCE_BODY,
    );
  });

  it('T4: NoCache blocks vector embedding/indexing on direct calls, missing provider/entities (H7), and thread restore', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', IsActive: true },
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', IsActive: true },
      ],
      'MJ: Inbox Messages': [
        { ID: 'm-restore-nocache', ThreadID: 'thr-restore-nocache', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, Subject: 'Restored Collab', BodyPlainText: 'SHOULD_NEVER_EMBED', IsDraft: false, OutboxState: 'None' },
      ],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');

    const createRecordsSpy = vi.fn(async () => ({ success: true }));
    const embedSpy = vi.fn(async () => [0.1, 0.2, 0.3]);
    const fakeVdb = {
      CreateRecords: createRecordsSpy,
      DeleteRecords: vi.fn(async () => ({ success: true })),
      QueryIndex: vi.fn(async () => ({ success: true, data: { matches: [] } })),
    } as unknown as InboxVectorDbParam;
    const fakeEmbedder: InboxVectorEmbedderParam = embedSpy;

    const sem = new InboxSemanticVectorService();
    sem.Configure({ VectorDB: fakeVdb, Embedder: fakeEmbedder, IndexName: 'mj-inbox-test' });

    // 1. Explicit NoCache option blocks BOTH IndexMessage and IndexAttachment
    const msgExplicit = await sem.IndexMessage(
      provider,
      alice,
      { ID: 'm-1', ThreadID: 't-1', AccountID: ACCT_OUTLOOK_ALICE_ID, OwnerUserID: ALICE_ID, Subject: 'S', BodyPlainText: 'SECRET_VEC_1' },
      { CachePolicy: 'NoCache' },
    );
    expect(msgExplicit.Indexed).toBe(false);
    expect(msgExplicit.RedactionModeID).toBe('NoCacheBlocked');

    const attExplicit = await sem.IndexAttachment(provider, alice, {
      MessageID: 'm-1',
      AttachmentID: 'att-1',
      ThreadID: 't-1',
      AccountID: ACCT_OUTLOOK_ALICE_ID,
      OwnerUserID: ALICE_ID,
      FileName: 'a.txt',
      ExtractedText: 'SECRET_ATT_1',
      CachePolicy: 'NoCache',
    });
    expect(attExplicit.Indexed).toBe(false);
    expect(attExplicit.RedactionModeID).toBe('NoCacheBlocked');

    // 2. Omitted explicit CachePolicy resolves account from DB and STILL blocks MJCollaboration!
    const msgDbLookup = await sem.IndexMessage(provider, alice, {
      ID: 'm-2',
      ThreadID: 't-2',
      AccountID: ACCT_COLLAB_ALICE_ID,
      OwnerUserID: ALICE_ID,
      Subject: 'Collab',
      BodyPlainText: 'SECRET_VEC_DB_LOOKUP',
    });
    expect(msgDbLookup.Indexed).toBe(false);
    expect(msgDbLookup.RedactionModeID).toBe('NoCacheBlocked');

    // 3. H7: Missing provider, missing user, or provider lacking Accounts/ChannelTypes entities MUST FAIL CLOSED!
    const msgNoProv = await sem.IndexMessage(null, null, {
      ID: 'm-no-prov',
      ThreadID: 't-no-prov',
      AccountID: ACCT_OUTLOOK_ALICE_ID,
      OwnerUserID: ALICE_ID,
      Subject: 'Missing provider',
      BodyPlainText: 'MUST_FAIL_CLOSED_WITHOUT_PROVIDER',
    });
    expect(msgNoProv.Indexed).toBe(false);
    expect(msgNoProv.RedactionModeID).toBe('NoCacheBlocked');

    const sparseProvider = createInMemoryProvider(
      { 'MJ: Inbox Messages': tables['MJ: Inbox Messages']! },
      { OmitEntities: ['MJ: Inbox Accounts', 'MJ: Inbox Channel Types'] },
    );
    const msgSparse = await sem.IndexMessage(sparseProvider, alice, {
      ID: 'm-sparse',
      ThreadID: 't-sparse',
      AccountID: ACCT_OUTLOOK_ALICE_ID,
      OwnerUserID: ALICE_ID,
      Subject: 'Missing entities',
      BodyPlainText: 'MUST_FAIL_CLOSED_WITHOUT_ENTITIES',
    });
    expect(msgSparse.Indexed).toBe(false);
    expect(msgSparse.RedactionModeID).toBe('NoCacheBlocked');

    expect(embedSpy).not.toHaveBeenCalled();
    expect(createRecordsSpy).not.toHaveBeenCalled();

    // 4. Cached OutlookGraph message DOES index normally
    const cachedIdx = await sem.IndexMessage(provider, alice, {
      ID: 'm-3',
      ThreadID: 't-3',
      AccountID: ACCT_OUTLOOK_ALICE_ID,
      OwnerUserID: ALICE_ID,
      Subject: 'Cached Email',
      BodyPlainText: 'Normal cached body text for semantic search.',
    });
    expect(cachedIdx.Indexed).toBe(true);
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(createRecordsSpy).toHaveBeenCalledTimes(1);

    // 5. Thread entity server restore MUST NOT reindex NoCache threads OR threads when account metadata is missing (H7)
    const reindexSpy = vi.spyOn(InboxSemanticVectorService.prototype, 'IndexMessage');
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(sparseProvider);
    const threadEnt = new MJInboxThreadEntityServer(provider.EntityByName('MJ: Inbox Threads')!);
    Object.defineProperty(threadEnt, 'ContextCurrentUser', { value: alice, configurable: true });
    Object.defineProperty(threadEnt, 'ID', { value: 'thr-restore-nocache', configurable: true });
    Object.defineProperty(threadEnt, 'AccountID', { value: ACCT_OUTLOOK_ALICE_ID, configurable: true });
    const reindexMethod = (
      threadEnt as unknown as { reindexRestoredThreadMessages: (threadId: string, p: IMetadataProvider | null) => Promise<void> }
    ).reindexRestoredThreadMessages.bind(threadEnt);
    await reindexMethod('thr-restore-nocache', sparseProvider);
    await reindexMethod('thr-restore-nocache', provider);
    expect(reindexSpy).not.toHaveBeenCalled();
  });

  it('T5: NoCache blocks AI triage/draft/promotion, enforces fail-closed Search & ListThreads on metadata lookup errors (H6), pre-paginates GraphContributor affirmatively (M1/H7), and memoizes SimulateTriagePlan channel lookups (M10)', async () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const STALE_SECRET_TOKEN = 'STALE_SEARCH_ORACLE_TOKEN_9401';
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        {
          ID: 'pol-1',
          Scope: 'Org Default',
          OwnerUserID: null,
          PolicyJSON: JSON.stringify({
            EnableAITriage: true,
            EnableAIDrafts: true,
            DraftPromptName: 'Inbox: Draft Reply',
            InternalDomains: ['example.org'],
          }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Alice Collab', AddressOrHandle: 'alice@example.org', IsActive: true },
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: THR_NOCACHE_ID,
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderThreadID: CONV_SHARED_ID,
          Subject: 'Quarterly Security Review',
          Snippet: STALE_SECRET_TOKEN,
          TriageSummary: 'STALE_SUMMARY_NEVER_RETURN',
          Status: 'Open',
          DeletionState: 'Active',
          LastMessageAt: now,
          MessageCount: 1,
        },
        {
          ID: THR_CACHED_ID,
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderThreadID: 'out-thr-cached',
          Subject: 'Quarterly Security Review Cached',
          Snippet: 'Cached outlook summary text',
          TriageSummary: 'Cached AI summary',
          Status: 'Open',
          DeletionState: 'Active',
          LastMessageAt: now,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: MSG_NOCACHE_ID,
          ThreadID: THR_NOCACHE_ID,
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'cd-1',
          Direction: 'Inbound',
          SenderName: 'Bob',
          SenderAddress: 'bob@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Quarterly Security Review',
          BodyPlainText: STALE_SECRET_TOKEN,
          IsDraft: false,
          OutboxState: 'None',
          ReceivedAt: now,
        },
        {
          ID: MSG_CACHED_ID,
          ThreadID: THR_CACHED_ID,
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'out-1',
          Direction: 'Inbound',
          SenderName: 'Bob',
          SenderAddress: 'bob@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Quarterly Security Review Cached',
          BodyPlainText: 'Cached body about security review.',
          IsDraft: false,
          OutboxState: 'None',
          ReceivedAt: now,
        },
      ],
      'MJ: Inbox Entity Links': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Promotion Sinks': [{ ID: 'sink-1', Name: 'CoreInboxSnapshot', DriverClass: 'CoreInboxSnapshot', IsActive: true }],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'Quarterly Security Review', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      Members: [{ ID: 'mem-1', Name: 'Acme', Email: 'bob@example.org' }],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');
    const promptCalls: AIPromptParams[] = [];
    const aiService = new InboxAIService(createMockPromptRunner((p) => promptCalls.push(p)));
    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET, AIService: aiService });

    // 1. TriageThread, DraftReply, PreviewPromotion, AttachToRecord, and UpdateAccessibleThread(TriageSummary) blocked
    const triageRes = await svc.TriageThread(provider, alice, THR_NOCACHE_ID);
    expect(triageRes.Success).toBe(false);
    expect(triageRes.ErrorCode).toBe('NOCACHE_POLICY_BLOCKED');

    const draftRes = await svc.DraftReply(provider, alice, { ThreadID: THR_NOCACHE_ID });
    expect(draftRes.Success).toBe(false);
    expect(draftRes.ErrorCode).toBe('DRAFT_BLOCKED');

    const previewRes = await svc.PreviewPromotion(provider, alice, THR_NOCACHE_ID, MSG_NOCACHE_ID, []);
    expect(previewRes.Success).toBe(false);
    expect(previewRes.ErrorMessage).toMatch(/NoCache/i);

    const attachRes = await svc.AttachToRecord(provider, alice, {
      ThreadID: THR_NOCACHE_ID,
      MessageID: MSG_NOCACHE_ID,
      TargetEntityID: ENTITY_MEMBERS_ID,
      TargetRecordID: 'mem-1',
      Mode: 'Shared Snapshot',
      AcknowledgeWarnings: true,
    });
    expect(attachRes.Success).toBe(false);
    expect(attachRes.ErrorMessage).toMatch(/NoCache/i);

    const updateSummaryRes = await svc.UpdateAccessibleThread(provider, alice, THR_NOCACHE_ID, {
      TriageSummary: 'MUST_NOT_PERSIST_ON_NOCACHE',
    });
    expect(updateSummaryRes.Success).toBe(false);
    expect(updateSummaryRes.ErrorMessage).toMatch(/NoCache/i);

    // 2. M10: SimulateTriagePlan across multiple threads sharing an account memoizes channel-type lookups!
    const THR_CACHED_EXTRA_ID = '70000000-0000-4000-8000-000000000004';
    tables['MJ: Inbox Threads']!.push({
      ID: THR_CACHED_EXTRA_ID,
      AccountID: ACCT_OUTLOOK_ALICE_ID,
      OwnerUserID: ALICE_ID,
      ProviderThreadID: 'out-thr-cached-2',
      Subject: 'Second Security Review Cached',
      Snippet: 'Second cached thread',
      TriageSummary: 'Second cached summary',
      Status: 'Open',
      DeletionState: 'Active',
      LastMessageAt: new Date('2026-12-27T12:00:00Z'),
      MessageCount: 1,
    });
    provider.RunView.mockClear();
    const snapshotThreads = () =>
      JSON.stringify(
        tables['MJ: Inbox Threads']!.map(({ LatestResult: _lr, ...rest }) => rest),
      );
    const beforeThreadsSnapshot = snapshotThreads();
    const simRes = await svc.SimulateTriagePlan(provider, alice, {
      IncludeAITriage: true,
      ProposedRules: [
        {
          Name: 'Archive Security Review',
          ConditionsJSON: JSON.stringify({ SubjectContains: 'Security Review' }),
          ActionsJSON: JSON.stringify({ Archive: true }),
        },
      ],
    });
    expect(simRes.Success).toBe(true);
    const noCacheSim = simRes.Threads.find((t) => t.ThreadID === THR_NOCACHE_ID);
    expect(noCacheSim?.MatchedRuleNames).toContain('Archive Security Review');
    const simChTypeQueries = provider.RunView.mock.calls.filter(
      (c) => (c[0] as RunViewParams).EntityName === 'MJ: Inbox Channel Types' &&
        String((c[0] as RunViewParams).ExtraFilter ?? '').includes(CH_OUTLOOK_ID),
    );
    // 2 Outlook threads share 1 channel type -> at most 1 individual channelType lookup inside SimulateTriagePlan!
    expect(simChTypeQueries.length).toBeLessThanOrEqual(2);
    for (const call of promptCalls) {
      expect(JSON.stringify(call)).not.toContain(STALE_SECRET_TOKEN);
    }
    expect(snapshotThreads()).toBe(beforeThreadsSnapshot);

    // 3. Search blocks stale Snippet/BodyPlainText oracle, still matches Subject, and scrubs returned detached threads
    expect(matchesSqlLikePattern('Alpha_Beta', '%Alpha\\_Beta%', '\\')).toBe(true);
    expect(matchesSqlLikePattern('Alpha Beta', '%Alpha\\_Beta%', '\\')).toBe(false);
    expect(matchesSqlLikePattern('100% done', '%100\\%%', '\\')).toBe(true);
    expect(matchesSqlLikePattern('1000 done', '%100\\%%', '\\')).toBe(false);

    const oracleSearch = await svc.Search(provider, alice, { Query: STALE_SECRET_TOKEN });
    expect(oracleSearch.Threads.find((t) => t.ID === THR_NOCACHE_ID)).toBeUndefined();

    const subjectSearch = await svc.Search(provider, alice, { Query: 'Quarterly Security Review' });
    const returnedNoCache = subjectSearch.Threads.find((t) => t.ID === THR_NOCACHE_ID);
    expect(returnedNoCache).toBeDefined();
    expect(returnedNoCache?.Snippet).toBeNull();
    expect(returnedNoCache?.TriageSummary).toBeNull();
    expect(tables['MJ: Inbox Threads']![0]!['Snippet']).toBe(STALE_SECRET_TOKEN);

    // 4. H6: Failed MJ: Inbox Accounts lookup MUST FAIL CLOSED in BOTH Search AND ListThreads!
    const failingAccountProvider = createInMemoryProvider(tables, {
      OnRunView: (params) =>
        params.EntityName === 'MJ: Inbox Accounts'
          ? { Success: false, ErrorMessage: 'simulated account metadata outage' }
          : undefined,
    });
    const failedOracleSearch = await svc.Search(failingAccountProvider, alice, { Query: STALE_SECRET_TOKEN });
    expect(failedOracleSearch.Threads).toHaveLength(0);
    const failedSubjectSearch = await svc.Search(failingAccountProvider, alice, { Query: 'Quarterly Security Review' });
    expect(failedSubjectSearch.Threads.every((t) => t.Snippet === null && t.TriageSummary === null)).toBe(true);
    const failedList = await svc.ListThreads(failingAccountProvider, alice, {});
    expect(failedList.Threads.every((t) => t.Snippet === null && t.TriageSummary === null)).toBe(true);

    // When channel type resolves cleanly but CapabilitiesJSON is malformed/missing, CachePolicy fails
    // closed to NoCache while Subject search & ListThreads continue working with scrubbed Snippet/TriageSummary!
    const malformedCapsTables: Record<string, MockRow[]> = {
      ...tables,
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: '{malformed-json' },
      ],
    };
    const malformedCapsProvider = createInMemoryProvider(malformedCapsTables);
    const malformedOracle = await svc.Search(malformedCapsProvider, alice, { Query: 'Cached outlook summary text' });
    expect(malformedOracle.Threads.find((t) => t.ID === THR_CACHED_ID)).toBeUndefined();
    const malformedSubject = await svc.Search(malformedCapsProvider, alice, { Query: 'Quarterly Security Review Cached' });
    expect(malformedSubject.Threads.some((t) => t.ID === THR_CACHED_ID)).toBe(true);
    expect(malformedSubject.Threads.every((t) => t.Snippet === null && t.TriageSummary === null)).toBe(true);
    const malformedList = await svc.ListThreads(malformedCapsProvider, alice, {});
    expect(malformedList.Threads.length).toBeGreaterThan(0);
    expect(malformedList.Threads.every((t) => t.Snippet === null && t.TriageSummary === null)).toBe(true);

    // 5. M1 + H7: InboxGraphContributor fails closed on missing metadata AND uses affirmative AccountID IN pre-pagination!
    const contributor = new InboxGraphContributor();
    const sparseGraphProvider = createInMemoryProvider(
      { 'MJ: Inbox Threads': tables['MJ: Inbox Threads']!, 'MJ: Inbox Messages': tables['MJ: Inbox Messages']! },
      { OmitEntities: ['MJ: Inbox Accounts', 'MJ: Inbox Channel Types'] },
    );
    expect(
      await contributor.ExtractQueryContext({ EntityName: 'MJ: Inbox Threads', RecordID: THR_CACHED_ID }, alice, sparseGraphProvider),
    ).toBeNull();
    expect(
      await contributor.ExtractQueryContext({ EntityName: 'MJ: Inbox Threads', RecordID: THR_NOCACHE_ID }, alice, provider),
    ).toBeNull();

    const cachedCtx = await contributor.ExtractQueryContext(
      { EntityName: 'MJ: Inbox Threads', RecordID: THR_CACHED_ID },
      alice,
      provider,
    );
    expect(cachedCtx).not.toBeNull();
    // With THR_NOCACHE_ID ahead of THR_CACHED_EXTRA_ID and limit=1, affirmative pre-pagination returns THR_CACHED_EXTRA_ID!
    const privateHits = await contributor.SearchOwnPrivateItems(cachedCtx!, alice, provider, 1);
    expect(privateHits.map((h) => h.RecordID)).toEqual([THR_CACHED_EXTRA_ID]);
    // With failing account lookup, SearchOwnPrivateItems fails closed to []!
    expect(await contributor.SearchOwnPrivateItems(cachedCtx!, alice, failingAccountProvider, 5)).toEqual([]);
  });

  it('T6: GetThread live-hydrates NoCache bodies without DB write-back or backing-row mutation (M8), scrubs CanonicalDigest/MetadataJSON/triageProvenance/anchors/non-committed rows (H8), and fails closed on revocation and FLS denial', async () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const LIVE_COLLAB_BODY = 'LIVE_HYDRATED_COLLAB_BODY_FROM_CONVERSATION_DETAILS';
    const saveCalls: Array<{ entityName: string; id: unknown }> = [];

    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-1', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Alice Collab', AddressOrHandle: 'alice@example.org', IsActive: true },
        { ID: ACCT_COLLAB_BOB_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: BOB_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Bob Collab', AddressOrHandle: 'bob@example.org', IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'Executive Deal Room', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-bob', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-live-1', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: ALICE_ID, Message: LIVE_COLLAB_BODY, HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      Members: [{ ID: 'mem-1', Name: 'Acme Corp', Email: 'alice@example.org' }],
    };
    const provider = createInMemoryProvider(tables, {
      DenyBodyReadForRoleId: ROLE_RESTRICTED_ID,
      OnSave: (entityName, row) => {
        saveCalls.push({ entityName, id: row['ID'] });
      },
    });
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org', ROLE_STANDARD_ID);
    const bob = makeUser(provider, BOB_ID, 'Bob', 'bob@example.org', ROLE_STANDARD_ID);
    const bobRestricted = makeUser(provider, BOB_ID, 'Bob Restricted', 'bob@example.org', ROLE_RESTRICTED_ID);
    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

    await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    await svc.SyncAccount(provider, bob, ACCT_COLLAB_BOB_ID, true);

    const aliceThr = tables['MJ: Inbox Threads']!.find((t) => t['OwnerUserID'] === ALICE_ID)!;
    const bobThr = tables['MJ: Inbox Threads']!.find((t) => t['OwnerUserID'] === BOB_ID)!;
    const aliceMsg = tables['MJ: Inbox Messages']!.find((m) => m['OwnerUserID'] === ALICE_ID)!;
    const bobMsg = tables['MJ: Inbox Messages']!.find((m) => m['OwnerUserID'] === BOB_ID)!;
    saveCalls.length = 0;

    // 1. Authorized owner & grantee get live hydrated body with ZERO DB writes
    const aliceView = await svc.GetThread(provider, alice, String(aliceThr['ID']));
    expect(aliceView.Thread?.Snippet).toBeNull();
    expect(aliceView.Messages[0]?.BodyPlainText).toBe(LIVE_COLLAB_BODY);
    expect(aliceMsg['BodyPlainText']).toBeNull();
    expect(saveCalls).toHaveLength(0);

    const bobView = await svc.GetThread(provider, bob, String(bobThr['ID']));
    expect(bobView.Messages[0]?.BodyPlainText).toBe(LIVE_COLLAB_BODY);
    expect(bobMsg['BodyPlainText']).toBeNull();
    expect(saveCalls).toHaveLength(0);

    // 2. FLS-denied caller receives NO hydrated body
    const bobFlsDenied = await svc.GetThread(provider, bobRestricted, String(bobThr['ID']));
    expect(bobFlsDenied.Messages[0]?.BodyPlainText ?? null).toBeNull();

    // 3. H8 + M8: Revoke Bob's permission + inject stale CRLF body, CanonicalDigest, MetadataJSON previews,
    //    triageProvenance prose, stored TextQuoteAnchorJSON link, AND a stale non-committed draft row!
    tables['MJ: Resource Permissions']!.length = 0;
    const rawCrlfBody = 'STALE_DB_BODY_LINE1\r\nSTALE_DB_BODY_LINE2';
    bobMsg['BodyPlainText'] = rawCrlfBody;
    bobMsg['CanonicalDigest'] = 'stale-digest-should-scrub';
    bobMsg['MetadataJSON'] = JSON.stringify({
      bodyPreview: 'STALE_PREVIEW_H8',
      attachments: [{ FileName: 'secret.pdf', extractedText: 'STALE_ATTACHMENT_H8', text: 'STALE_TEXT_H8' }],
      triageProvenance: {
        Reasoning: 'STALE_TRIAGE_REASONING_H8',
        FollowUp: 'STALE_FOLLOWUP_H8',
        DraftProposal: 'STALE_DRAFT_PROPOSAL_H8',
      },
      keepSafeKey: 'ok',
    });
    bobThr['Snippet'] = 'STALE_SNIPPET_AFTER_REVOCATION';
    bobThr['TriageSummary'] = 'STALE_TRIAGE_SUMMARY_AFTER_REVOCATION';
    // Non-committed draft row on NoCache thread MUST ALSO be detached & scrubbed!
    tables['MJ: Inbox Messages']!.push({
      ID: '80000000-0000-4000-8000-000000009999',
      ThreadID: bobThr['ID'],
      AccountID: ACCT_COLLAB_BOB_ID,
      OwnerUserID: BOB_ID,
      ProviderMessageID: 'draft-stale-h8',
      Direction: 'Outbound',
      SenderAddress: 'bob@example.org',
      RecipientsJSON: '[]',
      Subject: 'Stale draft',
      BodyPlainText: 'STALE_UNCOMMITTED_DRAFT_BODY_H8',
      CanonicalDigest: 'stale-draft-digest',
      MetadataJSON: JSON.stringify({ bodyPreview: 'STALE_DRAFT_PREVIEW_H8' }),
      IsDraft: true,
      OutboxState: 'None',
      ReceivedAt: now,
    });
    // Stored link with TextQuoteAnchorJSON quote excerpt
    tables['MJ: Inbox Entity Links']!.push({
      ID: 'e-lnk-h8',
      ThreadID: bobThr['ID'],
      MessageID: bobMsg['ID'],
      TargetEntityID: ENTITY_MEMBERS_ID,
      TargetEntity: 'Members',
      TargetRecordID: 'mem-1',
      TargetDisplayName: 'Acme Corp',
      State: 'Active',
      ResolverID: 'DeterministicT0',
      ResolvedForUserID: BOB_ID,
      TextQuoteAnchorJSON: JSON.stringify({ Exact: 'STALE_ANCHOR_EXCERPT_H8', Prefix: '', Suffix: '' }),
    });

    const bobRevoked = await svc.GetThread(provider, bob, String(bobThr['ID']));
    expect(bobRevoked.Thread?.Snippet).toBeNull();
    expect(bobRevoked.Thread?.TriageSummary).toBeNull();
    expect(bobRevoked.Messages).toHaveLength(2);
    for (const returnedMsg of bobRevoked.Messages) {
      expect(returnedMsg.BodyPlainText).toBeNull();
      expect(returnedMsg.CanonicalDigest).toBeNull();
      const metaStr = String(returnedMsg.MetadataJSON ?? '');
      expect(metaStr).not.toContain('STALE_PREVIEW_H8');
      expect(metaStr).not.toContain('STALE_ATTACHMENT_H8');
      expect(metaStr).not.toContain('STALE_TEXT_H8');
      expect(metaStr).not.toContain('STALE_TRIAGE_REASONING_H8');
      expect(metaStr).not.toContain('STALE_FOLLOWUP_H8');
      expect(metaStr).not.toContain('STALE_DRAFT_PROPOSAL_H8');
      expect(metaStr).not.toContain('STALE_DRAFT_PREVIEW_H8');
    }
    // Anchor quote excerpts MUST be suppressed on NoCache!
    for (const link of bobRevoked.ReanchoredLinks) {
      expect(link.MatchedText).toBeNull();
      expect(link.Anchor).toBeNull();
    }
    // M8: Backing CRLF body in memory MUST remain completely unmutated!
    expect(bobMsg['BodyPlainText']).toBe(rawCrlfBody);
    expect(saveCalls).toHaveLength(0);
  });

  it('T7: Direct outbound SendOrReply on NoCache scrubs post-dispatch DB columns and ingestion triage runs deterministic rules with 0 LLM calls', async () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const DIRECT_SEND_SECRET = 'DIRECT_NOCACHE_OUTBOUND_SECRET_3318';
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        {
          ID: 'pol-1',
          Scope: 'Org Default',
          OwnerUserID: null,
          PolicyJSON: JSON.stringify({
            EnableAITriage: true,
            UndoWindowSeconds: 15,
            InternalDomains: ['example.org'],
          }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Alice Collab', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'Urgent Compliance Note', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-bob', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-det-1', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: BOB_ID, Message: 'CONFIDENTIAL_DET_RULE_BODY', HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Rules': [
        {
          ID: 'rule-urgent-subject',
          OwnerUserID: ALICE_ID,
          Name: 'Tag Compliance Subject',
          Priority: 10,
          Scope: 'User',
          ConditionsJSON: JSON.stringify({ SubjectContains: 'Compliance' }),
          ActionsJSON: JSON.stringify({ Priority: 'High' }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
    };
    const provider = createInMemoryProvider(tables);
    const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');
    const promptCalls: AIPromptParams[] = [];
    const aiService = new InboxAIService(createMockPromptRunner((p) => promptCalls.push(p)));
    const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET, AIService: aiService });

    const syncRes = await svc.SyncAccount(provider, alice, ACCT_COLLAB_ALICE_ID, true);
    expect(syncRes.Success).toBe(true);
    expect(promptCalls).toHaveLength(0);
    const thr = tables['MJ: Inbox Threads']![0]!;
    expect(thr['TriagePriority']).toBe('High');
    expect(thr['TriageSummary'] ?? null).toBeNull();
    expect(thr['Snippet']).toBeNull();

    // Direct SendOrReply on NoCache dispatches immediately (even with UndoWindowSeconds=15) with ZERO body persisted to Inbox Messages!
    const observedPersistedBodies: unknown[] = [];
    const spyingProvider = createInMemoryProvider(tables, {
      OnSave: (entityName, row) => {
        if (entityName === 'MJ: Inbox Messages') {
          observedPersistedBodies.push(row['BodyPlainText']);
        }
      },
    });
    const sendRes = await svc.SendOrReply(spyingProvider, alice, {
      AccountID: ACCT_COLLAB_ALICE_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
      Subject: 'Direct NoCache Collab',
      BodyPlainText: DIRECT_SEND_SECRET,
    });
    expect(sendRes.Success).toBe(true);
    expect(sendRes.OutboxState).toBe('Sent');
    expect(observedPersistedBodies.every((b) => b === null || b === undefined)).toBe(true);
    const sentMsg = tables['MJ: Inbox Messages']!.find((m) => m['ID'] === sendRes.MessageID)!;
    const sentThr = tables['MJ: Inbox Threads']!.find((t) => t['ID'] === sendRes.ThreadID)!;
    expect(sentMsg['BodyPlainText']).toBeNull();
    expect(sentMsg['BodyHTML'] ?? null).toBeNull();
    expect(sentMsg['CanonicalDigest']).toBeNull();
    expect(sentThr['Snippet']).toBeNull();
    expect(tables['MJ: Conversation Details']!.some((d) => d['Message'] === DIRECT_SEND_SECRET)).toBe(true);
    const liveView = await svc.GetThread(spyingProvider, alice, String(sentThr['ID']));
    expect(liveView.Messages.some((m) => m.BodyPlainText === DIRECT_SEND_SECRET)).toBe(true);
    expect(sentMsg['BodyPlainText']).toBeNull();
  });

  it('T8: All 6 cached channel drivers + LocalJson 4-source sync preserve cached bodies, read-state transitions (M6), tighten cleanly to NoCache (incl. thread-only scrub H4), and batch policy resolution in O(1) queries (M2)', async () => {
    const now = new Date('2026-12-28T12:00:00Z');

    // 1. All 4 LocalJsonMultiSource virtual sources declare EncryptedBodyCache with 90-day retention
    for (const src of ['Slack', 'Teams', 'Calendar', 'Email'] as const) {
      const caps = BuildLocalJsonSourceCapabilities(src);
      expect(caps.CachePolicy).toBe('EncryptedBodyCache');
      expect(caps.MaxCacheDays).toBe(90);
    }

    // 2. Parameterized verification across all 6 cached drivers
    const cachedDrivers: ReadonlyArray<{ Name: string; Driver: BaseInboxChannelProvider }> = [
      { Name: 'OutlookGraph', Driver: new OutlookGraphInboxProvider() },
      { Name: 'GmailOAuth', Driver: new GmailOAuthInboxProvider() },
      { Name: 'TeamsDelegatedChat', Driver: new TeamsDelegatedChatInboxProvider() },
      { Name: 'Slack', Driver: new SlackInboxProvider() },
      { Name: 'SharedMailbox', Driver: new SharedMailboxInboxProvider() },
      { Name: 'LocalJsonMultiSource', Driver: new LocalJsonMultiSourceInboxProvider() },
    ];

    for (let i = 0; i < cachedDrivers.length; i++) {
      const { Name, Driver } = cachedDrivers[i]!;
      const chId = `40000000-0000-4000-8000-00000000010${i}`;
      const acctId = `50000000-0000-4000-8000-00000000010${i}`;
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Channel Types': [
          { ID: chId, Name, DriverClass: Name, IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
        ],
        'MJ: Inbox Accounts': [
          { ID: acctId, ChannelTypeID: chId, OwnerUserID: ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true },
        ],
        'MJ: Inbox Threads': [],
        'MJ: Inbox Messages': [],
      };
      const provider = createInMemoryProvider(tables);
      const alice = makeUser(provider, ALICE_ID, 'Alice', 'alice@example.org');

      expect(
        ResolveEffectiveInboxCachePolicy({
          Driver,
          ChannelType: { DriverClass: Name, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
        }),
      ).toBe('EncryptedBodyCache');

      const ctx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: { UserID: ALICE_ID, ContextUser: alice, IsSystem: false },
        ChannelType: tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
        Account: tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
        ChannelDriver: Driver,
        HmacSecret: TEST_HMAC_SECRET,
        InternalDomains: ['example.org'],
      };
      const bodyText = `Cached body for ${Name}`;
      const item = {
        ProviderThreadID: `thr-${Name}`,
        ProviderMessageID: `msg-${Name}`,
        Direction: 'Inbound' as const,
        SenderName: 'Partner',
        SenderAddress: 'partner@example.org',
        Recipients: [{ Address: 'alice@example.org', Role: 'To' as const, IsExternal: false }],
        Subject: `Subject ${Name}`,
        BodyPlainText: bodyText,
        BodyHTML: `<p>${bodyText}</p>`,
        ReceivedAt: now,
        SentAt: now,
        IsRead: false,
        HasExplicitReadState: true,
        CursorTimestampMs: now.getTime(),
      };

      const first = await PersistNormalizedSyncItems(ctx, [item], `test.${Name}.first`);
      expect(first.SyncedMessages).toBe(1);
      expect(tables['MJ: Inbox Messages']![0]!['IsRead']).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!['IsRead']).toBe(false);

      const second = await PersistNormalizedSyncItems(ctx, [{ ...item, IsRead: true }], `test.${Name}.dup`);
      expect(second.SyncedMessages).toBe(0);
      // M6: Assert BOTH message AND thread read-state flipped cleanly while preserving cached body/digest/snippet
      expect(tables['MJ: Inbox Messages']![0]!['IsRead']).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!['IsRead']).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!['UnreadCount']).toBe(0);
      expect(tables['MJ: Inbox Messages']![0]!['BodyPlainText']).toBe(bodyText);
      expect(tables['MJ: Inbox Messages']![0]!['CanonicalDigest']).toBeTruthy();
      expect(tables['MJ: Inbox Threads']![0]!['Snippet']).toBe(bodyText);

      // DB tightening to NoCache scrubs both existing row and thread snippet on re-sync
      tables['MJ: Inbox Channel Types']![0]!['CapabilitiesJSON'] = JSON.stringify({ CachePolicy: 'NoCache' });
      await PersistNormalizedSyncItems(ctx, [item], `test.${Name}.tightened`);
      expect(tables['MJ: Inbox Messages']![0]!['BodyPlainText']).toBeNull();
      expect(tables['MJ: Inbox Messages']![0]!['BodyHTML']).toBeNull();
      expect(tables['MJ: Inbox Messages']![0]!['CanonicalDigest']).toBeNull();
      expect(tables['MJ: Inbox Threads']![0]!['Snippet']).toBeNull();
    }

    // 3. M6 + H4: Exercise real LocalJsonMultiSourceInboxProvider.SyncAccount across ALL 4 virtual sources (Email, Slack, Teams, Calendar)
    //    using isolated constructor-injected tmpDir (ZERO process.env mutation!)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-nocache-t8-'));
    try {
      const mailbox = 'alice@example.org';
      fs.writeFileSync(
        path.join(tmpDir, `${mailbox}.json`),
        JSON.stringify({
          Mailbox: mailbox,
          Messages: [
            {
              ID: 'lj-email-1',
              ThreadID: 'lj-thr-email-1',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'bob@example.org',
              FromName: 'Bob',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              BCCRecipients: [],
              Subject: 'LocalJson Email',
              Body: 'Email cached body text',
              IsRead: false,
              CreatedAt: '2026-12-28T10:00:00.000Z',
            },
          ],
          Events: [
            {
              ID: 'lj-cal-1',
              Subject: 'LocalJson Calendar Invite',
              Body: 'Calendar cached agenda text',
              Organizer: 'bob@example.org',
              Attendees: [{ Email: mailbox, Name: 'Alice', Required: true, Response: 'NotResponded' }],
              StartTime: '2026-12-29T15:00:00.000Z',
              EndTime: '2026-12-29T16:00:00.000Z',
              IsRead: false,
              LastModified: '2026-12-28T10:05:00.000Z',
            },
          ],
          SlackChannels: [
            {
              ID: 'C100',
              Name: 'eng-ops',
              Kind: 'Channel',
              Participants: [
                { Handle: 'bob', Name: 'Bob', Email: 'bob@example.org' },
                { Handle: 'alice', Name: 'Alice', Email: mailbox },
              ],
            },
          ],
          SlackMessages: [
            {
              ID: 'sm-100',
              Ts: '1766916600.000100',
              ChannelID: 'C100',
              SenderHandle: 'bob',
              SenderName: 'Bob',
              SenderEmail: 'bob@example.org',
              Body: 'Slack cached channel message',
              IsRead: false,
              CreatedAt: '2026-12-28T10:10:00.000Z',
            },
          ],
          TeamsChats: [
            {
              ID: 'chat-200',
              Topic: 'Release Room',
              Participants: [
                { Email: 'bob@example.org', Name: 'Bob' },
                { Email: mailbox, Name: 'Alice' },
              ],
            },
          ],
          TeamsMessages: [
            {
              ID: 'tm-200',
              ChatID: 'chat-200',
              SenderEmail: 'bob@example.org',
              SenderName: 'Bob',
              Body: 'Teams cached chat message',
              IsRead: false,
              CreatedAt: '2026-12-28T10:15:00.000Z',
            },
          ],
        }),
        'utf8',
      );
      const ljTables: Record<string, MockRow[]> = {
        'MJ: Inbox Channel Types': [
          {
            ID: '40000000-0000-4000-8000-000000000999',
            Name: 'LocalJsonMultiSource',
            DriverClass: 'LocalJsonMultiSource',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
          },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: '50000000-0000-4000-8000-000000000999',
            ChannelTypeID: '40000000-0000-4000-8000-000000000999',
            OwnerUserID: ALICE_ID,
            AccountScope: 'Personal',
            AddressOrHandle: mailbox,
            IsActive: true,
            SyncPolicyJSON: JSON.stringify({ PersistWrites: false, Sources: ['Email', 'Calendar', 'Slack', 'Teams'] }),
          },
        ],
        'MJ: Inbox Threads': [],
        'MJ: Inbox Messages': [],
      };
      const ljProvider = createInMemoryProvider(ljTables);
      const alice = makeUser(ljProvider, ALICE_ID, 'Alice', mailbox);
      const isolatedDriver = new LocalJsonMultiSourceInboxProvider(tmpDir);
      const ljCtx: InboxChannelProviderContext = {
        Provider: ljProvider,
        Principal: { UserID: ALICE_ID, ContextUser: alice, IsSystem: false },
        ChannelType: ljTables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
        Account: ljTables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
        ChannelDriver: isolatedDriver,
        HmacSecret: TEST_HMAC_SECRET,
        InternalDomains: ['example.org'],
      };
      const ljRes = await isolatedDriver.SyncAccount(ljCtx, true);
      expect(ljRes.SyncedMessages).toBe(4);
      const syncedKinds = new Set(ljTables['MJ: Inbox Messages']!.map((m) => m['SourceChannelKind']));
      expect(syncedKinds).toEqual(new Set(['Email', 'Calendar', 'Slack', 'Teams']));
      expect(ljTables['MJ: Inbox Messages']!.every((m) => typeof m['BodyPlainText'] === 'string' && String(m['BodyPlainText']).length > 0)).toBe(true);

      // Tighten to NoCache with thread-only stale Snippet/TriageSummary (already-null message bodies) -> LocalJson MUST scrub threads (H4)!
      for (const m of ljTables['MJ: Inbox Messages']!) {
        m['BodyPlainText'] = null;
        m['BodyHTML'] = null;
        m['CanonicalDigest'] = null;
      }
      ljTables['MJ: Inbox Threads']![0]!['Snippet'] = 'THREAD_ONLY_STALE_SNIPPET';
      ljTables['MJ: Inbox Threads']![0]!['TriageSummary'] = 'THREAD_ONLY_STALE_SUMMARY';
      ljTables['MJ: Inbox Channel Types']![0]!['CapabilitiesJSON'] = JSON.stringify({ CachePolicy: 'NoCache' });
      await isolatedDriver.SyncAccount(ljCtx, false);
      expect(ljTables['MJ: Inbox Threads']![0]!['Snippet']).toBeNull();
      expect(ljTables['MJ: Inbox Threads']![0]!['TriageSummary']).toBeNull();
      expect(ljTables['MJ: Inbox Threads']!.every((t) => t['Snippet'] == null && t['TriageSummary'] == null)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 4. M2 batched O(1) query-count regression across 12 accounts (at most 2 RunView calls, NOT 24!)
    const batchTables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) },
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [],
    };
    const twelveIds: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const id = `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      twelveIds.push(id);
      batchTables['MJ: Inbox Accounts']!.push({
        ID: id,
        ChannelTypeID: i % 3 === 0 ? CH_COLLAB_ID : CH_OUTLOOK_ID,
        OwnerUserID: ALICE_ID,
        AccountScope: 'Personal',
        IsActive: true,
      });
    }
    const batchProvider = createInMemoryProvider(batchTables);
    const alice = makeUser(batchProvider, ALICE_ID, 'Alice', 'alice@example.org');
    batchProvider.RunView.mockClear();

    const resolvedMap = await ResolveAccountsEffectiveCachePolicies(batchProvider, alice, twelveIds);
    expect(batchProvider.RunView.mock.calls.length).toBeLessThanOrEqual(2);
    for (let i = 1; i <= 12; i++) {
      const id = twelveIds[i - 1]!;
      expect(resolvedMap.Get(id)).toBe(i % 3 === 0 ? 'NoCache' : 'EncryptedBodyCache');
    }
  });

  it('T9: Enforces failed-scrub sync failure & cursor hold (H5), reconciliation scrubbing (H4), ambiguous placeholder refusal (M7), and atomic cancel/failure scrubbing with checked Save() (H3)', async () => {
    const now = new Date('2026-12-28T12:00:00Z');

    // 1. H4: reconcileByInternetMessageId (moved message) scrubs stale message body/metadata AND parent thread Snippet/TriageSummary!
    const movedTables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: 'thr-moved-1',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderThreadID: 'conv-moved-1',
          Subject: 'Moved Thread',
          Snippet: 'STALE_MOVED_SNIPPET',
          TriageSummary: 'STALE_MOVED_SUMMARY',
          Status: 'Open',
          DeletionState: 'Active',
          LastMessageAt: now,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-moved-1',
          ThreadID: 'thr-moved-1',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'old-folder-pid',
          Direction: 'Inbound',
          SenderAddress: 'bob@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Moved Thread',
          BodyPlainText: 'STALE_MOVED_BODY',
          BodyHTML: '<p>STALE_MOVED_HTML</p>',
          CanonicalDigest: 'stale-moved-digest',
          MetadataJSON: JSON.stringify({ internetMessageId: '<moved-imid-1@example.org>', bodyPreview: 'STALE_MOVED_PREVIEW' }),
          IsDraft: false,
          OutboxState: 'None',
          ReceivedAt: now,
        },
      ],
    };
    const movedProvider = createInMemoryProvider(movedTables);
    const aliceMoved = makeUser(movedProvider, ALICE_ID, 'Alice', 'alice@example.org');
    const movedCtx: InboxChannelProviderContext = {
      Provider: movedProvider,
      Principal: { UserID: ALICE_ID, ContextUser: aliceMoved, IsSystem: false },
      ChannelType: movedTables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
      Account: movedTables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
      ChannelDriver: new OutlookGraphInboxProvider(),
      HmacSecret: TEST_HMAC_SECRET,
      InternalDomains: ['example.org'],
    };
    const movedRes = await PersistNormalizedSyncItems(
      movedCtx,
      [
        {
          ProviderThreadID: 'conv-moved-1',
          ProviderMessageID: 'new-folder-pid',
          InternetMessageID: '<moved-imid-1@example.org>',
          Direction: 'Inbound',
          SenderAddress: 'bob@example.org',
          Recipients: [{ Address: 'alice@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Moved Thread',
          BodyPlainText: 'Moved body text',
          ReceivedAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.movedReconcile',
    );
    expect(movedRes.ErrorMessage).toBeUndefined();
    expect(movedTables['MJ: Inbox Messages']![0]!['ProviderMessageID']).toBe('new-folder-pid');
    expect(movedTables['MJ: Inbox Messages']![0]!['BodyPlainText']).toBeNull();
    expect(movedTables['MJ: Inbox Messages']![0]!['BodyHTML']).toBeNull();
    expect(movedTables['MJ: Inbox Messages']![0]!['CanonicalDigest']).toBeNull();
    expect(String(movedTables['MJ: Inbox Messages']![0]!['MetadataJSON'])).not.toContain('STALE_MOVED_PREVIEW');
    expect(movedTables['MJ: Inbox Threads']![0]!['Snippet']).toBeNull();
    expect(movedTables['MJ: Inbox Threads']![0]!['TriageSummary']).toBeNull();

    // 2. H5: Simulated rejected Save() during mandatory NoCache message scrub MUST fail the sync item and NOT advance cursor!
    movedTables['MJ: Inbox Messages']![0]!['BodyPlainText'] = 'STALE_FAIL_SAVE_BODY';
    const prevCursorIso = '2026-12-27T00:00:00.000Z';
    movedTables['MJ: Inbox Accounts']![0]!['SyncCursorJSON'] = JSON.stringify({ syncedAt: prevCursorIso });
    const failingSaveProvider = createInMemoryProvider(movedTables, {
      OnSave: (entityName) => (entityName === 'MJ: Inbox Messages' ? false : true),
    });
    const failScrubRes = await PersistNormalizedSyncItems(
      { ...movedCtx, Provider: failingSaveProvider },
      [
        {
          ProviderThreadID: 'conv-moved-1',
          ProviderMessageID: 'new-folder-pid',
          Direction: 'Inbound',
          SenderAddress: 'bob@example.org',
          Recipients: [{ Address: 'alice@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Moved Thread',
          BodyPlainText: 'Trigger scrub failure',
          ReceivedAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.failScrubSave',
    );
    expect(failScrubRes.ErrorMessage).toMatch(/mandatory NoCache scrub/i);
    const nextCursor = JSON.parse(failScrubRes.NextCursorJSON ?? '{}') as { syncedAt?: string };
    expect(nextCursor.syncedAt).not.toBe(now.toISOString());

    // 3. M7 + H4: Ambiguous scrubbed NoCache placeholders stay unreconciled; unique placeholder reconciles AND scrubs metadata + thread summary!
    const phTables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: 'thr-ph-1',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderThreadID: 'conv-ph-1',
          Subject: 'Follow up',
          Snippet: 'STALE_PH_SNIPPET',
          TriageSummary: 'STALE_PH_SUMMARY',
          Status: 'Open',
          DeletionState: 'Active',
          LastMessageAt: now,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-ph-1',
          ThreadID: 'thr-ph-1',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'graph-sent-111',
          Direction: 'Outbound',
          SenderAddress: 'alice@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Follow up',
          BodyPlainText: null,
          BodyHTML: null,
          CanonicalDigest: null,
          MetadataJSON: JSON.stringify({ bodyPreview: 'STALE_PH_META' }),
          IsDraft: false,
          OutboxState: 'Sent',
          SentAt: now,
        },
        {
          ID: 'msg-ph-2',
          ThreadID: 'thr-ph-1',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'graph-sent-222',
          Direction: 'Outbound',
          SenderAddress: 'alice@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Follow up',
          BodyPlainText: null,
          BodyHTML: null,
          CanonicalDigest: null,
          MetadataJSON: JSON.stringify({}),
          IsDraft: false,
          OutboxState: 'Sent',
          SentAt: now,
        },
      ],
    };
    const phProvider = createInMemoryProvider(phTables);
    const alicePh = makeUser(phProvider, ALICE_ID, 'Alice', 'alice@example.org');
    const phCtx: InboxChannelProviderContext = {
      Provider: phProvider,
      Principal: { UserID: ALICE_ID, ContextUser: alicePh, IsSystem: false },
      ChannelType: phTables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
      Account: phTables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
      ChannelDriver: new OutlookGraphInboxProvider(),
      HmacSecret: TEST_HMAC_SECRET,
      InternalDomains: ['example.org'],
    };
    // With 2 identical scrubbed placeholders -> ambiguous -> MUST NOT hijack either placeholder (creates new row instead)!
    const ambigRes = await PersistNormalizedSyncItems(
      phCtx,
      [
        {
          ProviderThreadID: 'conv-ph-1',
          ProviderMessageID: 'real-sent-ambig',
          Direction: 'Outbound',
          SenderAddress: 'alice@example.org',
          Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Follow up',
          BodyPlainText: 'Ambiguous body',
          SentAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.ambigPlaceholder',
    );
    expect(ambigRes.SyncedMessages).toBe(1);
    expect(phTables['MJ: Inbox Messages']!.some((m) => m['ProviderMessageID'] === 'graph-sent-111')).toBe(true);
    expect(phTables['MJ: Inbox Messages']!.some((m) => m['ProviderMessageID'] === 'graph-sent-222')).toBe(true);

    // Remove second placeholder -> unique candidate reconciles AND scrubs MetadataJSON + Thread Snippet/TriageSummary (H4)!
    phTables['MJ: Inbox Messages'] = phTables['MJ: Inbox Messages']!.filter((m) => m['ID'] === 'msg-ph-1');
    const uniqueRes = await PersistNormalizedSyncItems(
      phCtx,
      [
        {
          ProviderThreadID: 'conv-ph-1',
          ProviderMessageID: 'real-sent-unique',
          Direction: 'Outbound',
          SenderAddress: 'alice@example.org',
          Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
          Subject: 'Follow up',
          BodyPlainText: 'Unique body',
          SentAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.uniquePlaceholder',
    );
    expect(uniqueRes.SyncedMessages).toBe(0);
    expect(phTables['MJ: Inbox Messages']![0]!['ProviderMessageID']).toBe('real-sent-unique');
    expect(String(phTables['MJ: Inbox Messages']![0]!['MetadataJSON'])).not.toContain('STALE_PH_META');
    expect(phTables['MJ: Inbox Threads']![0]!['Snippet']).toBeNull();
    expect(phTables['MJ: Inbox Threads']![0]!['TriageSummary']).toBeNull();

    // 4. H3: Rejected Save() during cancelMessageWithReason reports failure (never silently succeeds),
    //    CancelPendingForInactiveUser atomically scrubs NoCache rows, and Failed dispatch scrubs before Save()!
    const h3Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-1', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ UndoWindowSeconds: 0, InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-h3', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: CONV_SHARED_ID, Subject: 'H3', Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-h3-cancel',
          ThreadID: 'thr-h3',
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'pending-h3-1',
          Direction: 'Outbound',
          MessageKind: 'Original',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'H3',
          BodyPlainText: 'LEGACY_STALE_PENDING_BODY',
          BodyHTML: '<p>LEGACY</p>',
          CanonicalDigest: 'legacy-digest',
          IsDraft: true,
          OutboxState: 'Pending Approval',
          ApprovalRequestID: 'req-h3-reject',
        },
        {
          ID: 'msg-h3-inactive',
          ThreadID: 'thr-h3',
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'pending-h3-2',
          Direction: 'Outbound',
          MessageKind: 'Original',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'H3 Inactive',
          BodyPlainText: 'LEGACY_STALE_INACTIVE_BODY',
          BodyHTML: '<p>LEGACY2</p>',
          CanonicalDigest: 'legacy-digest-2',
          IsDraft: false,
          OutboxState: 'Queued Undo',
        },
      ],
      'MJ: AI Agent Requests': [
        { ID: 'req-h3-reject', AgentID: AGENT_ID, RequestForUserID: ALICE_ID, ResponseByUserID: ALICE_ID, Status: 'Rejected', Request: '{}' },
      ],
    };
    const rejectSaveProvider = createInMemoryProvider(h3Tables, {
      OnSave: (entityName, row) => (entityName === 'MJ: Inbox Messages' && row['ID'] === 'msg-h3-cancel' ? false : true),
    });
    const aliceH3 = makeUser(rejectSaveProvider, ALICE_ID, 'Alice', 'alice@example.org');
    const h3Svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
    const rejectedCancel = await h3Svc.ProcessApprovedSendRequests(rejectSaveProvider, aliceH3);
    expect(rejectedCancel.CancelledCount).toBe(0);
    expect(rejectedCancel.Errors.length).toBeGreaterThan(0);

    // Reset the failed-save row's in-memory state back to what stayed in DB before exercising CancelPendingForInactiveUser
    h3Tables['MJ: Inbox Messages']![0]!['OutboxState'] = 'Pending Approval';
    h3Tables['MJ: Inbox Messages']![0]!['BodyPlainText'] = 'LEGACY_STALE_PENDING_BODY';
    h3Tables['MJ: Inbox Messages']![0]!['BodyHTML'] = '<p>LEGACY</p>';
    h3Tables['MJ: Inbox Messages']![0]!['CanonicalDigest'] = 'legacy-digest';

    // CancelPendingForInactiveUser atomically scrubs NoCache rows before Save()
    const okProvider = createInMemoryProvider(h3Tables);
    const inactiveCount = await h3Svc.CancelPendingForInactiveUser(okProvider, aliceH3, ALICE_ID);
    expect(inactiveCount).toBe(2);
    for (const m of h3Tables['MJ: Inbox Messages']!) {
      expect(m['OutboxState']).toBe('Cancelled');
      expect(m['BodyPlainText']).toBeNull();
      expect(m['BodyHTML']).toBeNull();
      expect(m['CanonicalDigest']).toBeNull();
    }

    // Failed dispatch on NoCache scrubs BEFORE Save()
    const collabDriver = h3Svc.ChannelRegistry.ResolveDriver('MJCollaboration');
    vi.spyOn(collabDriver, 'DispatchMessage').mockRejectedValueOnce(new Error('Simulated provider dispatch outage'));
    const failDispatch = await h3Svc.SendOrReply(okProvider, aliceH3, {
      AccountID: ACCT_COLLAB_ALICE_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
      Subject: 'H3 Failed Dispatch',
      BodyPlainText: 'FAILED_DISPATCH_SECRET_BODY',
    });
    expect(failDispatch.Success).toBe(false);
    expect(failDispatch.OutboxState).toBe('Failed');
    const failedRow = h3Tables['MJ: Inbox Messages']!.find((m) => m['ID'] === failDispatch.MessageID)!;
    expect(failedRow['BodyPlainText']).toBeNull();
    expect(failedRow['BodyHTML']).toBeNull();
    expect(failedRow['CanonicalDigest']).toBeNull();
  });

  it('T10: Round 3 adversarial regressions — SendDraft cleared HTML/preview scrub (H2), atomic DB cancel tx rollback & dispatch cancel failure propagation (H3), malformed metadata scrub (H4), failed collab/reconcile inspection hold (H5), unforgeable vector gate (H7), revoked draft manifest subject suppression & zero GetThread write-back (H8/M8), 26+ placeholder ambiguity (M7), and fail-closed NoCache live reply hydration (M9)', async () => {
    const now = new Date('2026-12-28T12:00:00Z');

    // 1. H4: ScrubNoCacheMetadataJsonString fails closed on truncated malformed JSON AND non-object JSON
    const malformedRes = ScrubNoCacheMetadataJsonString('{"bodyPreview":"stale preview",');
    expect(malformedRes).toEqual({ Value: null, Changed: true });
    expect(ScrubNoCacheMetadataJsonString('"raw secret string"')).toEqual({ Value: null, Changed: true });
    expect(ScrubNoCacheMetadataJsonString('["stale array preview"]')).toEqual({ Value: null, Changed: true });
    expect(ScrubNoCacheMetadataJsonString(null)).toEqual({ Value: null, Changed: false });
    expect(ScrubNoCacheMetadataJsonString('   ')).toEqual({ Value: '   ', Changed: false });

    // 2. H7: Direct IndexMessage & IndexAttachment reject unverified { CachePolicy: 'EncryptedBodyCache' }
    //    with missing provider/user AND on a verified NoCache (MJCollaboration) account!
    const h7Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', IsActive: true },
      ],
    };
    const h7Provider = createInMemoryProvider(h7Tables);
    const aliceH7 = makeUser(h7Provider, ALICE_ID, 'Alice', 'alice@example.org');
    const h7EmbedSpy = vi.fn(async () => [0.1, 0.2, 0.3]);
    const h7CreateSpy = vi.fn(async () => ({ success: true }));
    const h7Sem = new InboxSemanticVectorService();
    h7Sem.Configure({
      VectorDB: {
        CreateRecords: h7CreateSpy,
        DeleteRecords: vi.fn(async () => ({ success: true })),
        QueryIndex: vi.fn(async () => ({ success: true, data: { matches: [] } })),
      } as unknown as InboxVectorDbParam,
      Embedder: h7EmbedSpy,
      IndexName: 'mj-inbox-r3-h7',
    });

    const nullOverrideMsg = await h7Sem.IndexMessage(
      null,
      null,
      { ID: 'm-h7-null', ThreadID: 't-h7', AccountID: ACCT_OUTLOOK_ALICE_ID, OwnerUserID: ALICE_ID, Subject: 'S', BodyPlainText: 'SECRET_NULL_OVERRIDE' },
      { CachePolicy: 'EncryptedBodyCache' },
    );
    expect(nullOverrideMsg.Indexed).toBe(false);
    expect(nullOverrideMsg.RedactionModeID).toBe('NoCacheBlocked');

    const collabOverrideMsg = await h7Sem.IndexMessage(
      h7Provider,
      aliceH7,
      { ID: 'm-h7-collab', ThreadID: 't-h7', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, Subject: 'S', BodyPlainText: 'SECRET_COLLAB_OVERRIDE' },
      { CachePolicy: 'EncryptedBodyCache' },
    );
    expect(collabOverrideMsg.Indexed).toBe(false);
    expect(collabOverrideMsg.RedactionModeID).toBe('NoCacheBlocked');

    const collabOverrideAtt = await h7Sem.IndexAttachment(h7Provider, aliceH7, {
      AttachmentID: 'att-h7',
      MessageID: 'm-h7-collab',
      ThreadID: 't-h7',
      AccountID: ACCT_COLLAB_ALICE_ID,
      OwnerUserID: ALICE_ID,
      FileName: 'secret.txt',
      ExtractedText: 'SECRET_ATTACHMENT_OVERRIDE',
      CachePolicy: 'EncryptedBodyCache',
    });
    expect(collabOverrideAtt.Indexed).toBe(false);
    expect(collabOverrideAtt.RedactionModeID).toBe('NoCacheBlocked');
    expect(h7EmbedSpy).not.toHaveBeenCalled();
    expect(h7CreateSpy).not.toHaveBeenCalled();

    // 3. H2: SendDraft on NoCache with cleared BodyPlainText: '' & omitted BodyHTML NEVER dispatches stale
    //    BodyHTML and scrubs stale MetadataJSON.bodyPreview BEFORE queuing/sending saves!
    const h2Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-h2', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ UndoWindowSeconds: 0, InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'H2 Draft Room', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-h2', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-h2-src', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: BOB_ID, Message: 'Live source text', HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-h2', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: CONV_SHARED_ID, Subject: 'H2 Draft Room', Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-h2-src',
          ThreadID: 'thr-h2',
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'cd-h2-src',
          Direction: 'Inbound',
          MessageKind: 'Original',
          RecipientsJSON: '[]',
          Subject: 'H2 Draft Room',
          BodyPlainText: null,
          IsDraft: false,
          OutboxState: 'None',
          ReceivedAt: now,
        },
        {
          ID: 'msg-h2-draft',
          ThreadID: 'thr-h2',
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'draft-h2-legacy',
          Direction: 'Outbound',
          MessageKind: 'Reply',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'Re: H2 Draft Room',
          BodyPlainText: 'OLD_DRAFT_TEXT',
          BodyHTML: '<p>STALE_OLD_HTML_NEVER_DISPATCH</p>',
          CanonicalDigest: 'stale-draft-digest',
          MetadataJSON: JSON.stringify({ bodyPreview: 'STALE_PREVIEW_MUST_SCRUB_BEFORE_SAVE' }),
          IsDraft: true,
          OutboxState: 'None',
          ReceivedAt: now,
        },
      ],
    };
    const savedMetadataSnapshots: string[] = [];
    const h2Provider = createInMemoryProvider(h2Tables, {
      OnSave: (entityName, row) => {
        if (entityName === 'MJ: Inbox Messages' && row['ID'] === 'msg-h2-draft') {
          savedMetadataSnapshots.push(String(row['MetadataJSON'] ?? ''));
        }
      },
    });
    const aliceH2 = makeUser(h2Provider, ALICE_ID, 'Alice', 'alice@example.org');
    const h2Svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
    const h2Driver = h2Svc.ChannelRegistry.ResolveDriver('MJCollaboration');
    const capturedDispatches: Array<{ BodyPlainText: string; BodyHTML?: string | null }> = [];
    vi.spyOn(h2Driver, 'DispatchMessage').mockImplementationOnce(async (_ctx, payload) => {
      capturedDispatches.push({ BodyPlainText: payload.BodyPlainText, BodyHTML: payload.BodyHTML });
      return { ProviderMessageID: 'cd-h2-sent', ProviderThreadID: CONV_SHARED_ID, SentAt: now.toISOString() };
    });
    const h2Preview = await h2Svc.PreviewAudience(h2Provider, aliceH2, {
      AccountID: ACCT_COLLAB_ALICE_ID,
      ThreadID: 'thr-h2',
      MessageKind: 'Reply',
      Recipients: [],
    });
    const h2SendRes = await h2Svc.SendDraft(h2Provider, aliceH2, 'msg-h2-draft', {
      BodyPlainText: '',
      ExpectedAudienceHash: h2Preview.AudienceHash!,
    });
    expect(h2SendRes.Success).toBe(true);
    expect(capturedDispatches).toHaveLength(1);
    expect(capturedDispatches[0]!.BodyPlainText).toBe('');
    expect(capturedDispatches[0]!.BodyHTML ?? null).toBeNull();
    expect(savedMetadataSnapshots.length).toBeGreaterThan(0);
    for (const snap of savedMetadataSnapshots) {
      expect(snap).not.toContain('STALE_PREVIEW_MUST_SCRUB_BEFORE_SAVE');
    }

    // 4. H3: Rejected cancelLoadedMessage in claimAndDispatchMessageInner NEVER reports OutboxState='Cancelled';
    //    AND atomic DatabaseProviderBase cancellation rolls back transaction when scrub Save() fails!
    const h3DispatchTables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-h3d', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ UndoWindowSeconds: 0, InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: false, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-h3d', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: CONV_SHARED_ID, Subject: 'H3D', Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-h3d-1',
          ThreadID: 'thr-h3d',
          AccountID: ACCT_COLLAB_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'queued-h3d-1',
          Direction: 'Outbound',
          MessageKind: 'Original',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'H3D',
          BodyPlainText: 'STALE_QUEUED_BODY',
          IsDraft: false,
          OutboxState: 'Queued Undo',
          OutboxSendsAt: new Date(now.getTime() - 1000),
        },
      ],
    };
    const h3FailSaveProv = createInMemoryProvider(h3DispatchTables, {
      OnSave: (entityName) => (entityName === 'MJ: Inbox Messages' ? false : true),
    });
    const aliceH3d = makeUser(h3FailSaveProv, ALICE_ID, 'Alice', 'alice@example.org');
    const h3dSvc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
    const claimPrivate = h3dSvc as unknown as {
      claimAndDispatchMessageInner: (
        p: IMetadataProvider,
        u: UserInfo,
        id: string,
        nowDate: Date,
        approved: boolean,
      ) => Promise<{ Dispatched: boolean; OutboxState: string; ErrorMessage?: string }>;
    };
    const dispatchFailCancel = await claimPrivate.claimAndDispatchMessageInner(
      h3FailSaveProv,
      aliceH3d,
      'msg-h3d-1',
      now,
      false,
    );
    expect(dispatchFailCancel.Dispatched).toBe(false);
    expect(dispatchFailCancel.OutboxState).not.toBe('Cancelled');
    expect(dispatchFailCancel.ErrorMessage).toMatch(/failed to persist cancellation\/scrub/i);

    // Real DatabaseProviderBase transaction rollback verification when NoCache scrub Save() fails
    let txCommits = 0;
    let txRollbacks = 0;
    const dbMockProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & IMetadataProvider;
    Object.defineProperty(dbMockProvider, 'PlatformKey', { get: () => 'sqlserver', configurable: true });
    Object.defineProperty(dbMockProvider, 'MJCoreSchemaName', { get: () => '__mj', configurable: true });
    Object.defineProperty(dbMockProvider, 'SupportsEntityTransactions', { get: () => true, configurable: true });
    Object.defineProperty(dbMockProvider, 'Entities', { get: () => h3FailSaveProv.Entities, configurable: true });
    Object.assign(dbMockProvider, {
      EntityByName: h3FailSaveProv.EntityByName.bind(h3FailSaveProv),
      GetEntityObject: h3FailSaveProv.GetEntityObject.bind(h3FailSaveProv),
      BeginEntityTransaction: async () => ({
        Commit: async () => {
          txCommits++;
        },
        Rollback: async () => {
          txRollbacks++;
        },
        IsNested: false,
      }),
      ExecuteSQL: async () => [{ AffectedRows: 1 }],
      RunView: async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: 'msg-db-tx-1',
                AccountID: ACCT_COLLAB_ALICE_ID,
                OwnerUserID: ALICE_ID,
                OutboxState: 'Cancelled',
                BodyPlainText: 'LEGACY_DB_BODY',
                BodyHTML: '<p>LEGACY</p>',
                CanonicalDigest: 'legacy-db-digest',
                MetadataJSON: '{"bodyPreview":"stale",',
                LatestResult: { CompleteMessage: 'Simulated scrub Save() rejection inside tx' },
                Save: async () => false,
              },
            ],
            RowCount: 1,
            TotalRowCount: 1,
          };
        }
        return RunView.FromMetadataProvider(h3FailSaveProv).RunView(params, aliceH3d);
      },
    });
    const atomicCancelPrivate = h3dSvc as unknown as {
      atomicallyCancelMessageByState: (
        p: IMetadataProvider,
        u: UserInfo,
        ownerId: string,
        m: Record<string, unknown>,
        expected: string,
        reason: string,
      ) => Promise<{ Cancelled: boolean; ErrorMessage?: string }>;
    };
    const dbRollbackRes = await atomicCancelPrivate.atomicallyCancelMessageByState(
      dbMockProvider,
      aliceH3d,
      ALICE_ID,
      { ID: 'msg-db-tx-1', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, OutboxState: 'Pending Approval' },
      'Pending Approval',
      'rejected',
    );
    expect(dbRollbackRes.Cancelled).toBe(false);
    expect(txRollbacks).toBe(1);
    expect(txCommits).toBe(0);

    // H3: Throwing Save() in BOTH cancelLoadedMessage and non-DB atomicallyCancelMessageByState restores
    // previous fields in memory and returns structured failure (never leaves OutboxState='Cancelled')!
    const throwingMsg: MockRow = {
      ID: 'msg-throw-cancel',
      AccountID: ACCT_COLLAB_ALICE_ID,
      OwnerUserID: ALICE_ID,
      OutboxState: 'Pending Approval',
      IsDraft: false,
      OutboxError: null,
      BodyPlainText: 'ORIG_THROW_BODY',
      BodyHTML: '<p>ORIG</p>',
      CanonicalDigest: 'orig-digest',
      MetadataJSON: '{"bodyPreview":"orig"}',
      Save: async () => {
        throw new Error('Simulated DB connection drop during Save');
      },
    };
    const cancelLoadedPrivate = h3dSvc as unknown as {
      cancelLoadedMessage: (
        p: IMetadataProvider,
        u: UserInfo,
        m: MockRow,
        reason: string,
        isNoCache: boolean,
      ) => Promise<{ Saved: boolean; ErrorMessage?: string }>;
    };
    const throwLoadedRes = await cancelLoadedPrivate.cancelLoadedMessage(
      h3FailSaveProv,
      aliceH3d,
      throwingMsg,
      'cancel reason',
      true,
    );
    expect(throwLoadedRes.Saved).toBe(false);
    expect(throwLoadedRes.ErrorMessage).toMatch(/Simulated DB connection drop/i);
    expect(throwingMsg['OutboxState']).toBe('Pending Approval');
    expect(throwingMsg['IsDraft']).toBe(false);
    expect(throwingMsg['BodyPlainText']).toBe('ORIG_THROW_BODY');

    const throwAtomicRes = await atomicCancelPrivate.atomicallyCancelMessageByState(
      h3FailSaveProv,
      aliceH3d,
      ALICE_ID,
      throwingMsg,
      'Pending Approval',
      'rejected',
    );
    expect(throwAtomicRes.Cancelled).toBe(false);
    expect(throwAtomicRes.ErrorMessage).toMatch(/Simulated DB connection drop/i);
    expect(throwingMsg['OutboxState']).toBe('Pending Approval');
    expect(throwingMsg['IsDraft']).toBe(false);
    expect(throwingMsg['BodyPlainText']).toBe('ORIG_THROW_BODY');

    // 5. H5: Failed MJ: Inbox Threads inspection in MJCollaborationInboxProvider.SyncAccount throws/holds cursor
    //    AND failed reconciliation lookups under NoCache throw InboxChannelError!
    const h5Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_COLLAB_ALICE_ID, ChannelTypeID: CH_COLLAB_ID, OwnerUserID: ALICE_ID, AccountScope: 'Native Virtual', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Conversations': [
        { ID: CONV_SHARED_ID, UserID: ALICE_ID, Name: 'H5 Room', IsArchived: false, ApplicationScope: 'Global', ApplicationID: null, __mj_UpdatedAt: now },
      ],
      'MJ: Resource Permissions': [
        { ID: 'rp-h5', ResourceTypeID: CONV_RESOURCE_TYPE_ID, ResourceRecordID: CONV_SHARED_ID, UserID: BOB_ID, Type: 'User', Status: 'Approved' },
      ],
      'MJ: Conversation Details': [
        { ID: 'cd-h5-1', ConversationID: CONV_SHARED_ID, Role: 'User', UserID: BOB_ID, Message: 'H5 body', HiddenToUser: false, Status: 'Complete', __mj_CreatedAt: now, __mj_UpdatedAt: now },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-h5-1', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: CONV_SHARED_ID, Subject: 'H5 Room', TriageSummary: 'STALE_H5_SUMMARY', Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': [
        { ID: 'msg-h5-1', ThreadID: 'thr-h5-1', AccountID: ACCT_COLLAB_ALICE_ID, OwnerUserID: ALICE_ID, ProviderMessageID: 'cd-h5-1', Direction: 'Inbound', RecipientsJSON: '[]', Subject: 'H5 Room', BodyPlainText: null, BodyHTML: null, CanonicalDigest: null, MetadataJSON: null, IsDraft: false, OutboxState: 'None', ReceivedAt: now },
      ],
      'MJ: Users': [
        { ID: ALICE_ID, Name: 'Alice', Email: 'alice@example.org', IsActive: true },
        { ID: BOB_ID, Name: 'Bob', Email: 'bob@example.org', IsActive: true },
      ],
    };
    const h5FailThreadsProv = createInMemoryProvider(h5Tables, {
      OnRunView: (p) =>
        p.EntityName === 'MJ: Inbox Threads'
          ? { Success: false, ErrorMessage: 'Simulated thread inspection outage' }
          : undefined,
    });
    const aliceH5 = makeUser(h5FailThreadsProv, ALICE_ID, 'Alice', 'alice@example.org');
    const collabProv = new MJCollaborationInboxProvider();
    await expect(
      collabProv.SyncAccount(
        {
          Provider: h5FailThreadsProv,
          Principal: { UserID: ALICE_ID, ContextUser: aliceH5, IsSystem: false },
          ChannelType: h5Tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
          Account: h5Tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
          ChannelDriver: collabProv,
          HmacSecret: TEST_HMAC_SECRET,
          InternalDomains: ['example.org'],
        },
        false,
      ),
    ).rejects.toThrow(/inspect existing NoCache collaboration threads/i);
    expect(h5Tables['MJ: Inbox Threads']![0]!['TriageSummary']).toBe('STALE_H5_SUMMARY');

    // 6. H8 + M8: Revoked draftSourceManifest clears draft Subject on NoCache GetThread AND malformed metadata
    //    scrubs to null AND NoCache email GetThread NEVER calls rawThread.Save() during audience self-heal!
    let h8ThreadSaves = 0;
    const h8Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Governance Policies': [
        { ID: 'pol-h8', Scope: 'Org Default', OwnerUserID: null, PolicyJSON: JSON.stringify({ InternalDomains: ['example.org'] }), IsActive: true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: 'thr-h8-r3',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderThreadID: 'out-h8-r3',
          Subject: 'H8 Thread',
          Status: 'Open',
          DeletionState: 'Active',
          IsExternalAudience: true, // Stale flag that would normally trigger email self-heal Save()!
          LastMessageAt: now,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: 'msg-h8-in',
          ThreadID: 'thr-h8-r3',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'out-m-in',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderAddress: 'bob@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'alice@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'H8 Thread',
          BodyPlainText: null,
          MetadataJSON: '{"bodyPreview":"malformed truncated preview",',
          IsDraft: false,
          OutboxState: 'None',
          ReceivedAt: now,
        },
        {
          ID: 'msg-h8-draft-revoked',
          ThreadID: 'thr-h8-r3',
          AccountID: ACCT_OUTLOOK_ALICE_ID,
          OwnerUserID: ALICE_ID,
          ProviderMessageID: 'out-m-draft',
          Direction: 'Outbound',
          SourceChannelKind: 'Email',
          SenderAddress: 'alice@example.org',
          RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
          Subject: 'RESTRICTED_GENERATED_DRAFT_SUBJECT_H8',
          BodyPlainText: 'STALE_DRAFT_BODY_H8',
          MetadataJSON: JSON.stringify({
            draftSourceManifest: [{ EntityID: ENTITY_MEMBERS_ID, RecordID: 'revoked-member-999' }],
            triageProvenance: {
              Reasoning: 'STALE_TRIAGE_REASONING',
              SourceManifest: [{ EntityID: ENTITY_MEMBERS_ID, RecordID: 'revoked-member-999' }],
            },
            bodyPreview: 'STALE_PREVIEW_H8',
          }),
          IsDraft: true,
          OutboxState: 'None',
          ReceivedAt: now,
        },
      ],
      Members: [], // Record 'revoked-member-999' is absent/revoked!
    };
    const h8Provider = createInMemoryProvider(h8Tables, {
      OnSave: (entityName) => {
        if (entityName === 'MJ: Inbox Threads') h8ThreadSaves++;
      },
    });
    const aliceH8 = makeUser(h8Provider, ALICE_ID, 'Alice', 'alice@example.org');
    const h8Svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
    const h8Detail = await h8Svc.GetThread(h8Provider, aliceH8, 'thr-h8-r3');
    // M8: Zero backing thread saves during NoCache GetThread!
    expect(h8ThreadSaves).toBe(0);
    // H4: Malformed metadata scrubbed to null on read model!
    const inView = h8Detail.Messages.find((m) => m.ID === 'msg-h8-in')!;
    expect(inView.MetadataJSON).toBeNull();
    // H8: Revoked draftSourceManifest AND triageProvenance.SourceManifest detected BEFORE scrubbing!
    const revokedDraftView = h8Detail.Messages.find((m) => m.ID === 'msg-h8-draft-revoked')!;
    expect(revokedDraftView.Subject).toBeNull();
    expect(revokedDraftView.BodyPlainText).toBeNull();
    const revokedDraftMeta = JSON.parse(String(revokedDraftView.MetadataJSON ?? '{}')) as {
      draftRevokedStale?: boolean;
      triageProvenance?: { RevokedStale?: boolean; Reasoning?: unknown };
    };
    expect(revokedDraftMeta.draftRevokedStale).toBe(true);
    expect(revokedDraftMeta.triageProvenance?.RevokedStale).toBe(true);
    expect(revokedDraftMeta.triageProvenance?.Reasoning ?? null).toBeNull();
    expect(String(revokedDraftView.MetadataJSON ?? '')).not.toContain('STALE_PREVIEW_H8');
    expect(String(revokedDraftView.MetadataJSON ?? '')).not.toContain('STALE_TRIAGE_REASONING');
    expect(String(revokedDraftView.MetadataJSON ?? '')).not.toContain('draftSourceManifest');

    // 7. M7: 26 scrubbed NoCache placeholders (matching at index 0 and index 25) MUST refuse ambiguous reconciliation!
    const m7Messages: MockRow[] = [];
    for (let i = 0; i < 26; i++) {
      m7Messages.push({
        ID: `80000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        ThreadID: 'thr-m7',
        AccountID: ACCT_OUTLOOK_ALICE_ID,
        OwnerUserID: ALICE_ID,
        ProviderMessageID: `graph-sent-${i + 1}`,
        Direction: 'Outbound',
        SenderAddress: 'alice@example.org',
        RecipientsJSON: JSON.stringify([{ Address: 'bob@example.org', Role: 'To', IsExternal: false }]),
        Subject: i === 0 || i === 25 ? 'M7 Ambiguous Subject' : `Other Subject ${i}`,
        BodyPlainText: null,
        BodyHTML: null,
        CanonicalDigest: null,
        MetadataJSON: JSON.stringify({}),
        IsDraft: false,
        OutboxState: 'Sent',
        SentAt: now,
      });
    }
    const m7Tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }) },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCT_OUTLOOK_ALICE_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-m7', AccountID: ACCT_OUTLOOK_ALICE_ID, OwnerUserID: ALICE_ID, ProviderThreadID: 'conv-m7', Subject: 'M7 Ambiguous Subject', Status: 'Open', DeletionState: 'Active', LastMessageAt: now },
      ],
      'MJ: Inbox Messages': m7Messages,
    };
    const m7Provider = createInMemoryProvider(m7Tables);
    const aliceM7 = makeUser(m7Provider, ALICE_ID, 'Alice', 'alice@example.org');
    const m7Res = await PersistNormalizedSyncItems(
      {
        Provider: m7Provider,
        Principal: { UserID: ALICE_ID, ContextUser: aliceM7, IsSystem: false },
        ChannelType: m7Tables['MJ: Inbox Channel Types']![0] as unknown as MJInboxChannelTypeEntity,
        Account: m7Tables['MJ: Inbox Accounts']![0] as unknown as MJInboxAccountEntity,
        ChannelDriver: new OutlookGraphInboxProvider(),
        HmacSecret: TEST_HMAC_SECRET,
        InternalDomains: ['example.org'],
      },
      [
        {
          ProviderThreadID: 'conv-m7',
          ProviderMessageID: 'real-sent-m7',
          Direction: 'Outbound',
          SenderAddress: 'alice@example.org',
          Recipients: [{ Address: 'bob@example.org', Role: 'To', IsExternal: false }],
          Subject: 'M7 Ambiguous Subject',
          BodyPlainText: 'Body',
          SentAt: now,
          CursorTimestampMs: now.getTime(),
        },
      ],
      'test.m7Placeholder26',
    );
    expect(m7Res.SyncedMessages).toBe(1);
    expect(m7Tables['MJ: Inbox Messages']!.some((m) => m['ProviderMessageID'] === 'graph-sent-1')).toBe(true);
    expect(m7Tables['MJ: Inbox Messages']!.some((m) => m['ProviderMessageID'] === 'graph-sent-26')).toBe(true);

    // 8. M9: Unavailable live hydration on NoCache reply fails closed instead of approving via metadata-only token!
    h2Tables['MJ: Conversation Details']!.length = 0; // Remove live source so HydrateMessageBodies returns empty!
    const m9SendRes = await h2Svc.SendOrReply(h2Provider, aliceH2, {
      ThreadID: 'thr-h2',
      MessageKind: 'Reply',
      Subject: 'Re: H2 Draft Room',
      BodyPlainText: 'Attempt reply with unavailable live source',
      ExpectedAudienceHash: h2Preview.AudienceHash!,
    });
    expect(m9SendRes.Success).toBe(false);
    expect(m9SendRes.ErrorMessage).toMatch(/live-hydrate NoCache reply source body/i);
  });
});
