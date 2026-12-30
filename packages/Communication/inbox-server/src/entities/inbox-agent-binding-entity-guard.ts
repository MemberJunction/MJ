/**
 * @fileoverview Unbypassable Entity-Layer Agent Inbox Binding Guard.
 *
 * Enforces per-user Connected Account Agent Bindings across ALL data-access paths whenever
 * an AI Agent is executing inside {@link AgentExecutionContext}:
 *
 * - **Interception Point A (`BaseEntity` `Load` / `InnerLoad` / `Save` / `Delete`):**
 *   Invoked by server entity subclasses for every personal Inbox entity
 *   (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`,
 *   `MJ: Inbox Accounts`, `MJ: Inbox Rules`).
 * - **Interception Point B (`PreRunView` & `PostRunView` hooks + `RegisterEntitySingleRecordReadChecker`
 *   + `RegisterPostRunViewProtectedEntity`):**
 *   Intercepts every `RunView`, `RunViews`, `RunViewsWithCacheCheck`, `Get Record`,
 *   `Get Records`, `Scoped Search`, `FullTextSearch`, GraphQL single-record query,
 *   `MJ: Record Changes` inspection, and raw/stored SQL query before any Inbox row can leak.
 *
 * Zero false positives:
 * - Human UI calls (no active `AgentExecutionContext`) bypass immediately with O(1) cost.
 * - Background server sync / outbox dispatch (no active `AgentExecutionContext` or System user)
 *   continue unaffected.
 * - Bound agents access ONLY the Inbox accounts bound to their own `AgentID` (never unbound
 *   accounts of the same user, and sub-agents never inherit another agent's bindings).
 *
 * @module @memberjunction/inbox-server
 */

import {
  AgentExecutionContext,
  AttachServerSecurityPredicate,
  BaseEntity,
  DatabaseProviderBase,
  GetDataHooks,
  Metadata,
  RegisterDataHook,
  RegisterEntitySingleRecordReadChecker,
  RegisterPostRunViewProtectedEntity,
  RunView,
  WellKnownUserSource,
  type AgentExecutionContextFrame,
  type IEntityDataProvider,
  type IMetadataProvider,
  type PostRunViewHook,
  type PreRunViewHook,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
  EscapeSQLString,
  GetGlobalObjectStore,
  IsValidUUID,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
} from '@memberjunction/global';
import {
  BuildAgentBindingDenial,
  ResolveAgentAccessibleInboxAccountsFromList,
  type AgentAccessibleInboxAccountsResult,
  type InboxAgentBindingDenial,
} from '../engine/inbox-agent-binding-gate.js';
import { MatchActiveInboxTriageWorkflowScope } from './inbox-server-scope.js';

/** Personal Inbox entities guarded at the Entity & RunView layer whenever an agent is active. */
export const INBOX_AGENT_BINDING_PROTECTED_ENTITIES = Object.freeze([
  'MJ: Inbox Threads',
  'MJ: Inbox Messages',
  'MJ: Inbox Entity Links',
  'MJ: Inbox Accounts',
  'MJ: Inbox Rules',
] as const);

export type InboxAgentBindingProtectedEntityName =
  (typeof INBOX_AGENT_BINDING_PROTECTED_ENTITIES)[number];

const PROTECTED_ENTITY_MAP_LOWER = new Map<string, InboxAgentBindingProtectedEntityName>(
  INBOX_AGENT_BINDING_PROTECTED_ENTITIES.map((name) => [name.toLowerCase(), name]),
);

const GUARD_HOOKS_REGISTERED_KEY = '__MJ_INBOX_AGENT_BINDING_ENTITY_GUARD_REGISTERED__';
const PRE_RUNVIEW_ACCESS_MAP_KEY = '__MJ_INBOX_AGENT_BINDING_PRE_ACCESS_MAP__';

const EXPLICIT_UUID_FILTER_RE = /\b(AccountID|ID)\s*=\s*'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'/gi;

/**
 * Structured fail-closed exception thrown whenever an AI agent executing inside
 * {@link AgentExecutionContext} attempts to load, query, or mutate a personal Inbox entity
 * without an active per-user Connected Account Agent Binding.
 */
export class AgentInboxBindingError extends Error {
  public static readonly ErrorName = 'AgentInboxBindingError';
  public readonly ErrorCode = 'AGENT_NOT_BOUND' as const;
  public readonly AgentID: string;
  public readonly AgentName: string | null;
  public readonly EntityName: string;
  public readonly Denial: InboxAgentBindingDenial;

  constructor(params: {
    AgentID: string;
    AgentName?: string | null;
    EntityName: string;
    Denial: InboxAgentBindingDenial;
  }) {
    const cleanName = params.AgentName?.trim() || null;
    const agentLabel = cleanName ? `Agent '${cleanName}' (${params.AgentID})` : `Agent (${params.AgentID})`;
    const message =
      `[AGENT_NOT_BOUND] ${agentLabel} cannot access '${params.EntityName}': ${params.Denial.ErrorMessage} ` +
      'Grant access in My Connected Accounts -> Access & Bindings.';
    super(message);
    this.name = AgentInboxBindingError.ErrorName;
    this.AgentID = params.AgentID;
    this.AgentName = cleanName;
    this.EntityName = params.EntityName;
    this.Denial = params.Denial;
  }
}

/**
 * Narrow thread-level allowance granted strictly when an authorized Inbox triage workflow runs on
 * a shared thread whose `AccountID` is owned by another user while the current user also has
 * unbound connected accounts (Opus R5-H3). Authorizes ONLY `ThreadID` (and read-only lookup of
 * `AccountID`) — NEVER other threads on `AccountID` and NEVER the user's unbound accounts.
 */
export interface AuthorizedSharedThreadScope {
  readonly AccountID: string;
  readonly ThreadID: string;
}

interface StoredPreRunViewDecision {
  readonly EntityName: InboxAgentBindingProtectedEntityName;
  readonly Frame: AgentExecutionContextFrame;
  readonly Access: AgentAccessibleInboxAccountsResult;
  readonly AuthorizedSharedThread: AuthorizedSharedThreadScope | null;
  readonly User: UserInfo;
  readonly Provider: IMetadataProvider;
}

function getPreRunViewAccessMap(): WeakMap<RunViewParams, StoredPreRunViewDecision> {
  const store = GetGlobalObjectStore();
  if (store) {
    const existing = store[PRE_RUNVIEW_ACCESS_MAP_KEY];
    if (existing instanceof WeakMap) {
      return existing as WeakMap<RunViewParams, StoredPreRunViewDecision>;
    }
    const created = new WeakMap<RunViewParams, StoredPreRunViewDecision>();
    store[PRE_RUNVIEW_ACCESS_MAP_KEY] = created;
    return created;
  }
  return new WeakMap<RunViewParams, StoredPreRunViewDecision>();
}

/** Returns the canonical protected Inbox entity name if `entityName` is guarded, else `null`. */
export function MatchProtectedInboxEntityName(
  entityName: string | null | undefined,
): InboxAgentBindingProtectedEntityName | null {
  if (typeof entityName !== 'string') {
    return null;
  }
  const normalized = entityName.trim().toLowerCase();
  return PROTECTED_ENTITY_MAP_LOWER.get(normalized) ?? null;
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
  if (!user) {
    return false;
  }
  const systemUserId = UserCache.Instance?.GetSystemUser?.()?.ID;
  return Boolean(
    (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
      WellKnownUserSource.Instance.IsSystemUser(user),
  );
}

function isMetadataProvider(
  candidate: IEntityDataProvider | IMetadataProvider | null | undefined,
): candidate is IMetadataProvider {
  return Boolean(
    candidate &&
      typeof candidate === 'object' &&
      ('EntityByName' in candidate || 'Entities' in candidate || 'ProviderType' in candidate),
  );
}

function resolveMetadataProvider(
  explicitProvider: IEntityDataProvider | IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
): IMetadataProvider | null {
  if (isMetadataProvider(explicitProvider)) {
    return explicitProvider;
  }
  if (isMetadataProvider(user?.OwningProvider)) {
    return user.OwningProvider;
  }
  const globalMd = Metadata.Provider; // global-provider-ok: fallback when hook or entity has no bound provider
  return isMetadataProvider(globalMd) ? globalMd : null;
}

function quoteSqlColumn(provider: IMetadataProvider, columnName: string): string {
  if (provider instanceof DatabaseProviderBase) {
    return provider.QuoteIdentifier(columnName);
  }
  return `"${columnName}"`;
}

function buildFallbackDenial(agentId: string, reason: string): InboxAgentBindingDenial {
  return {
    ErrorCode: 'AGENT_NOT_BOUND',
    AgentID: agentId,
    ErrorMessage: reason,
    UnboundAccounts: [],
    PrimaryAccountTypeCode: null,
    PrimaryConnectedAccountID: null,
    RequiredScopes: [],
  };
}

function canUserAccessInboxAccountRow(
  user: UserInfo,
  account: Pick<MJInboxAccountEntity, 'OwnerUserID' | 'AccountScope' | 'SyncPolicyJSON'>,
): boolean {
  if (account.OwnerUserID && UUIDsEqual(account.OwnerUserID, user.ID)) {
    return true;
  }
  if (account.AccountScope === 'Personal') {
    return false;
  }
  if (user.IsOwner) {
    return true;
  }
  const policy = parsePolicyJson(account.SyncPolicyJSON);
  const allowedUsers = new UUIDSet(
    Array.isArray(policy.AuthorizedUserIDs)
      ? policy.AuthorizedUserIDs.filter((id): id is string => typeof id === 'string')
      : [],
  );
  if (allowedUsers.Has(user.ID)) {
    return true;
  }
  const allowedRoles = new UUIDSet(
    Array.isArray(policy.AuthorizedRoleIDs)
      ? policy.AuthorizedRoleIDs.filter((id): id is string => typeof id === 'string')
      : [],
  );
  const userRoles = user.UserRoles?.map((r) => r.RoleID) ?? [];
  return userRoles.some((rid) => allowedRoles.Has(rid));
}

function parsePolicyJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
}

type AccountGuardRow = Pick<
  MJInboxAccountEntity,
  | 'ID'
  | 'ChannelTypeID'
  | 'OwnerUserID'
  | 'UserConnectedAccountID'
  | 'AccountScope'
  | 'DisplayLabel'
  | 'SyncPolicyJSON'
  | 'IsActive'
>;

/**
 * Loads all user-accessible `MJ: Inbox Accounts` (both active and inactive, so historical
 * rows belonging to disconnected/deactivated connected accounts remain protected) and
 * resolves which accounts the executing agent holds valid per-user bindings for.
 * Runs strictly inside `AgentExecutionContext.Instance.RunWithoutAgent` to prevent recursion.
 */
async function resolveGuardInboxAccess(
  provider: IMetadataProvider,
  user: UserInfo,
  frame: AgentExecutionContextFrame,
  entityName: InboxAgentBindingProtectedEntityName,
): Promise<AgentAccessibleInboxAccountsResult> {
  return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const fields: string[] = [
      'ID',
      'ChannelTypeID',
      'OwnerUserID',
      'UserConnectedAccountID',
      'AccountScope',
      'DisplayLabel',
      'SyncPolicyJSON',
      'IsActive',
    ];
    const [ownRes, sharedRes] = await Promise.all([
      rv.RunView<AccountGuardRow>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: fields,
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}'`,
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      ),
      rv.RunView<AccountGuardRow>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: fields,
          ExtraFilter: `AccountScope = 'Org Shared'`,
          BypassCache: true,
          ResultType: 'simple',
        },
        systemUser,
      ),
    ]);

    if (!ownRes.Success) {
      throw new AgentInboxBindingError({
        AgentID: frame.AgentID,
        AgentName: frame.AgentName,
        EntityName: entityName,
        Denial: buildFallbackDenial(
          frame.AgentID,
          `Unable to verify Inbox connected account bindings for this agent (${ownRes.ErrorMessage || 'account lookup failed'}).`,
        ),
      });
    }

    const byId = new UUIDMap<MJInboxAccountEntity>();
    for (const acct of ownRes.Results) {
      if (acct.ID) {
        if (acct.AccountScope === 'Org Shared' && !canUserAccessInboxAccountRow(user, acct)) {
          continue;
        }
        byId.Set(acct.ID, acct as MJInboxAccountEntity);
      }
    }
    if (sharedRes.Success) {
      for (const acct of sharedRes.Results) {
        if (acct.ID && canUserAccessInboxAccountRow(user, acct) && !byId.Has(acct.ID)) {
          byId.Set(acct.ID, acct as MJInboxAccountEntity);
        }
      }
    }

    return ResolveAgentAccessibleInboxAccountsFromList(
      provider,
      user,
      frame.AgentID,
      [...byId.Values()],
    );
  });
}

async function resolveThreadAccountId(
  provider: IMetadataProvider,
  user: UserInfo,
  threadId: string | null | undefined,
): Promise<string | null> {
  const cleanId = typeof threadId === 'string' ? threadId.trim() : '';
  if (!cleanId) {
    return null;
  }
  return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; AccountID: string }>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'AccountID'],
        ExtraFilter: `ID = '${EscapeSQLString(cleanId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) {
      return null;
    }
    return res.Results[0].AccountID?.trim() || null;
  });
}

async function resolveThreadAccountIdsBatch(
  provider: IMetadataProvider,
  user: UserInfo,
  threadIds: ReadonlyArray<string>,
): Promise<UUIDMap<string>> {
  const out = new UUIDMap<string>();
  const uniqueIds = [...new UUIDSet(threadIds.filter((id) => Boolean(id && id.trim())))];
  if (uniqueIds.length === 0) {
    return out;
  }
  return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
    const rv = RunView.FromMetadataProvider(provider);
    const inList = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const res = await rv.RunView<{ ID: string; AccountID: string }>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'AccountID'],
        ExtraFilter: `ID IN (${inList})`,
        BypassCache: true,
        ResultType: 'simple',
      },
      user,
    );
    if (res.Success) {
      for (const row of res.Results) {
        if (row.ID && row.AccountID) {
          out.Set(row.ID, row.AccountID);
        }
      }
    }
    return out;
  });
}

function buildDenialForAccountId(
  frame: AgentExecutionContextFrame,
  access: AgentAccessibleInboxAccountsResult,
  targetAccountId: string | null | undefined,
): InboxAgentBindingDenial {
  if (targetAccountId) {
    const matched = access.UnboundConnectedAccounts.find((h) => UUIDsEqual(h.AccountID, targetAccountId));
    if (matched) {
      return BuildAgentBindingDenial(frame.AgentID, [matched]);
    }
  }
  if (access.BindingDenial) {
    return access.BindingDenial;
  }
  if (access.UnboundConnectedAccounts.length > 0) {
    return BuildAgentBindingDenial(frame.AgentID, access.UnboundConnectedAccounts);
  }
  return buildFallbackDenial(
    frame.AgentID,
    'This agent does not have an active connected account binding for the requested Inbox record.',
  );
}

function extractRowStringField(row: unknown, fieldName: string): string | null {
  if (!row || typeof row !== 'object') {
    return null;
  }
  if (row instanceof BaseEntity) {
    const field = row.GetFieldByName(fieldName);
    return typeof field?.Value === 'string' && field.Value.trim().length > 0 ? field.Value.trim() : null;
  }
  const rec = row as Record<string, unknown>;
  const direct = rec[fieldName];
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct.trim();
  }
  const lower = fieldName.toLowerCase();
  for (const [k, v] of Object.entries(rec)) {
    if (k.trim().toLowerCase() === lower && typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return null;
}

function clearEntityFieldsFailClosed(entity: BaseEntity): void {
  const fields = entity.Fields;
  if (!Array.isArray(fields)) {
    return;
  }
  for (const field of fields) {
    if (typeof field.ResetForInPlaceHydration === 'function') {
      field.ResetForInPlaceHydration();
    } else {
      field.Value = null;
    }
  }
}

async function resolveEntityNameFromRunViewParams(
  params: RunViewParams,
  provider: IMetadataProvider | null,
  user: UserInfo | null,
): Promise<InboxAgentBindingProtectedEntityName | null> {
  const direct = MatchProtectedInboxEntityName(params.EntityName);
  if (direct) {
    return direct;
  }
  const viewEntity = params.ViewEntity as { Entity?: string; EntityID?: string } | undefined;
  if (viewEntity) {
    const fromViewName = MatchProtectedInboxEntityName(viewEntity.Entity);
    if (fromViewName) {
      return fromViewName;
    }
    if (viewEntity.EntityID && provider) {
      return MatchProtectedInboxEntityName(provider.EntityByID(viewEntity.EntityID)?.Name);
    }
  }
  if (!params.EntityName && (params.ViewID || params.ViewName) && provider && user) {
    return resolveSavedViewEntityName(params, provider, user);
  }
  return null;
}

async function resolveSavedViewEntityName(
  params: RunViewParams,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<InboxAgentBindingProtectedEntityName | null> {
  return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
    const filter = params.ViewID
      ? `ID = '${EscapeSQLString(params.ViewID)}'`
      : `Name = '${EscapeSQLString(params.ViewName ?? '')}'`;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Entity?: string; EntityID?: string }>(
      {
        EntityName: 'MJ: User Views',
        Fields: ['ID', 'Entity', 'EntityID'],
        ExtraFilter: filter,
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) {
      return null;
    }
    const row = res.Results[0];
    return (
      MatchProtectedInboxEntityName(row.Entity) ??
      (row.EntityID ? MatchProtectedInboxEntityName(provider.EntityByID(row.EntityID)?.Name) : null)
    );
  });
}

function findExplicitlyTargetedUnboundAccountId(
  entityName: InboxAgentBindingProtectedEntityName,
  extraFilter: string | undefined,
  access: AgentAccessibleInboxAccountsResult,
): string | null {
  if (!extraFilter || access.UnboundConnectedAccounts.length === 0) {
    return null;
  }
  const unboundAccountIds = new UUIDSet(access.UnboundConnectedAccounts.map((h) => h.AccountID));
  const targetColumnLower = entityName === 'MJ: Inbox Accounts' ? 'id' : 'accountid';
  EXPLICIT_UUID_FILTER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPLICIT_UUID_FILTER_RE.exec(extraFilter)) !== null) {
    const col = match[1].toLowerCase();
    const uuid = match[2];
    if (col !== targetColumnLower || !IsValidUUID(uuid)) {
      continue;
    }
    if (unboundAccountIds.Has(uuid) && !access.AccessibleAccountIDs.Has(uuid)) {
      return uuid;
    }
  }
  return null;
}

function matchesSharedThreadScope(
  entityName: InboxAgentBindingProtectedEntityName,
  row: unknown,
  sharedScope: AuthorizedSharedThreadScope | null,
  forWrite: boolean,
): boolean {
  if (!sharedScope) {
    return false;
  }
  if (entityName === 'MJ: Inbox Accounts') {
    if (forWrite) {
      return false;
    }
    const id = extractRowStringField(row, 'ID');
    return Boolean(id && UUIDsEqual(id, sharedScope.AccountID));
  }
  if (entityName === 'MJ: Inbox Threads') {
    const id = extractRowStringField(row, 'ID');
    return Boolean(id && UUIDsEqual(id, sharedScope.ThreadID));
  }
  if (entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Entity Links') {
    const threadId = extractRowStringField(row, 'ThreadID');
    return Boolean(threadId && UUIDsEqual(threadId, sharedScope.ThreadID));
  }
  return false;
}

function buildAccountScopeSqlPredicate(
  entityName: InboxAgentBindingProtectedEntityName,
  provider: IMetadataProvider,
  accessibleIds: UUIDSet,
  sharedScope: AuthorizedSharedThreadScope | null = null,
): string | null {
  if (entityName === 'MJ: Inbox Rules') {
    return null;
  }
  const ids = [...accessibleIds];
  if (entityName === 'MJ: Inbox Accounts') {
    const accountIds = sharedScope ? [...new UUIDSet([...ids, sharedScope.AccountID])] : ids;
    if (accountIds.length === 0) {
      return '1 = 0';
    }
    const inList = accountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    return `${quoteSqlColumn(provider, 'ID')} IN (${inList})`;
  }
  const clauses: string[] = [];
  if (ids.length > 0) {
    const inList = ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    if (entityName === 'MJ: Inbox Threads' || entityName === 'MJ: Inbox Messages') {
      clauses.push(`${quoteSqlColumn(provider, 'AccountID')} IN (${inList})`);
    } else if (provider instanceof DatabaseProviderBase) {
      // MJ: Inbox Entity Links links via ThreadID -> vwInboxThreads.AccountID
      const threadsEntity = provider.EntityByName('MJ: Inbox Threads');
      if (threadsEntity?.SchemaName && threadsEntity?.BaseView) {
        const threadIdCol = quoteSqlColumn(provider, 'ThreadID');
        const idCol = quoteSqlColumn(provider, 'ID');
        const accountIdCol = quoteSqlColumn(provider, 'AccountID');
        const threadsView = provider.QuoteSchemaAndView(threadsEntity.SchemaName, threadsEntity.BaseView);
        clauses.push(`${threadIdCol} IN (SELECT ${idCol} FROM ${threadsView} WHERE ${accountIdCol} IN (${inList}))`);
      } else {
        return null;
      }
    } else {
      return null;
    }
  }
  if (sharedScope) {
    const safeThreadId = EscapeSQLString(sharedScope.ThreadID);
    if (entityName === 'MJ: Inbox Threads') {
      clauses.push(`${quoteSqlColumn(provider, 'ID')} = '${safeThreadId}'`);
    } else if (entityName === 'MJ: Inbox Messages' || entityName === 'MJ: Inbox Entity Links') {
      clauses.push(`${quoteSqlColumn(provider, 'ThreadID')} = '${safeThreadId}'`);
    }
  }
  if (clauses.length === 0) {
    return '1 = 0';
  }
  return clauses.length === 1 ? clauses[0] : `(${clauses.join(' OR ')})`;
}

/**
 * Resolves the active agent's Inbox binding status for `entityName`.
 * Returns `{ Enforced: false }` when no agent is executing or when the caller is `System`.
 * Throws {@link AgentInboxBindingError} fail-closed when an active agent lacks user/provider
 * context or has zero bound connected accounts while the user has >= 1 connected account.
 */
export async function EvaluateActiveAgentInboxAccess(
  entityName: InboxAgentBindingProtectedEntityName,
  contextUser: UserInfo | null | undefined,
  provider: IEntityDataProvider | IMetadataProvider | null | undefined,
): Promise<
  | { readonly Enforced: false }
  | {
      readonly Enforced: true;
      readonly Frame: AgentExecutionContextFrame;
      readonly Access: AgentAccessibleInboxAccountsResult;
      readonly AuthorizedSharedThread: AuthorizedSharedThreadScope | null;
      readonly User: UserInfo;
      readonly Provider: IMetadataProvider;
    }
> {
  const frame = AgentExecutionContext.Instance.GetCurrent();
  if (!frame) {
    return { Enforced: false };
  }
  if (isServerSystemUser(contextUser)) {
    return { Enforced: false };
  }
  const effectiveUser = contextUser ?? frame.ContextUser ?? null;
  if (isServerSystemUser(effectiveUser)) {
    return { Enforced: false };
  }
  const effectiveProvider = resolveMetadataProvider(provider, effectiveUser);
  if (!effectiveUser?.ID || !effectiveProvider) {
    throw new AgentInboxBindingError({
      AgentID: frame.AgentID,
      AgentName: frame.AgentName,
      EntityName: entityName,
      Denial: buildFallbackDenial(
        frame.AgentID,
        'Authenticated user and provider context are required to verify agent Inbox bindings.',
      ),
    });
  }

  const matchedWorkflowScope = MatchActiveInboxTriageWorkflowScope({
    AgentID: frame.AgentID,
    UserID: effectiveUser.ID,
    Provider: effectiveProvider,
  });
  const canMemoizeOnScope = Boolean(matchedWorkflowScope);
  const memoizedAccess = canMemoizeOnScope ? matchedWorkflowScope?.State.MemoizedGuardAccess : undefined;

  let access: AgentAccessibleInboxAccountsResult;
  let authorizedSharedThread: AuthorizedSharedThreadScope | null;
  if (memoizedAccess) {
    access = memoizedAccess;
    authorizedSharedThread = matchedWorkflowScope?.State.MemoizedGuardSharedThread ?? null;
  } else {
    const rawAccess = await resolveGuardInboxAccess(effectiveProvider, effectiveUser, frame, entityName);
    const narrowed = applyNarrowTriageWorkflowScopeGrant(rawAccess, frame, effectiveUser, effectiveProvider);
    access = narrowed.Access;
    authorizedSharedThread = narrowed.AuthorizedSharedThread;
    if (canMemoizeOnScope && matchedWorkflowScope && !access.FailClosedAllConnectedUnbound) {
      matchedWorkflowScope.State.MemoizedGuardAccess = access;
      matchedWorkflowScope.State.MemoizedGuardSharedThread = authorizedSharedThread;
    }
  }

  if (access.FailClosedAllConnectedUnbound) {
    throw new AgentInboxBindingError({
      AgentID: frame.AgentID,
      AgentName: frame.AgentName,
      EntityName: entityName,
      Denial: buildDenialForAccountId(frame, access, null),
    });
  }

  return {
    Enforced: true,
    Frame: frame,
    Access: access,
    AuthorizedSharedThread: authorizedSharedThread,
    User: effectiveUser,
    Provider: effectiveProvider,
  };
}

/**
 * When executing inside a server-minted {@link InboxTriageWorkflowScopeFrame} whose
 * `(WorkflowAgentID, UserID, Provider)` matches the active agent frame (Astra R5-H4),
 * permits ONLY the single authorized triage target while keeping every unbound connected account
 * of `effectiveUser` strictly blocked fail-closed by `#8324` (Opus R5-H3):
 * - User's own connected account -> promotes ONLY `scope.AccountID` into `AccessibleAccounts`.
 * - User's own non-connected account (`MJ Collaboration` / `Org Shared`, already in
 *   `AccessibleAccountIDs`) -> clears `FailClosedAllConnectedUnbound` while keeping unbound
 *   connected accounts strictly blocked.
 * - Shared thread owned by another user (`scope.AccountID` not in `AllUserAccounts`) -> clears
 *   `FailClosedAllConnectedUnbound` and returns a thread-scoped `AuthorizedSharedThread` grant
 *   covering ONLY `scope.ThreadID` (never adding the sharer's entire account to `AccessibleAccountIDs`).
 */
function applyNarrowTriageWorkflowScopeGrant(
  access: AgentAccessibleInboxAccountsResult,
  frame: AgentExecutionContextFrame,
  effectiveUser: UserInfo,
  effectiveProvider: IMetadataProvider,
): {
  readonly Access: AgentAccessibleInboxAccountsResult;
  readonly AuthorizedSharedThread: AuthorizedSharedThreadScope | null;
} {
  const scope = MatchActiveInboxTriageWorkflowScope({
    AgentID: frame.AgentID,
    UserID: effectiveUser.ID,
    Provider: effectiveProvider,
  });
  if (!scope) {
    return { Access: access, AuthorizedSharedThread: null };
  }
  const targetAccount = access.AllUserAccounts.find((a) => UUIDsEqual(a.ID, scope.AccountID));
  if (!targetAccount) {
    // Shared thread whose AccountID belongs to another user (InboxService loaded and authorized the
    // thread access for this user before minting the triage workflow scope). Clear the global
    // fail-closed lock while scoping access strictly to scope.ThreadID.
    return {
      Access: {
        ...access,
        FailClosedAllConnectedUnbound: false,
        BindingDenial: null,
      },
      AuthorizedSharedThread: {
        AccountID: scope.AccountID,
        ThreadID: scope.ThreadID,
      },
    };
  }
  if (access.AccessibleAccountIDs.Has(targetAccount.ID)) {
    // Auto-provisioned MJ Collaboration or Org Shared mailbox (already accessible without OAuth binding):
    // clear global fail-closed lock while leaving the user's unbound connected accounts strictly blocked.
    return {
      Access: {
        ...access,
        FailClosedAllConnectedUnbound: false,
        BindingDenial: null,
      },
      AuthorizedSharedThread: null,
    };
  }

  const nextAccessible = [...access.AccessibleAccounts, targetAccount];
  const nextAccessibleIds = new UUIDSet([...access.AccessibleAccountIDs, targetAccount.ID]);
  const nextBoundConnectedIds = new UUIDSet([...access.BoundConnectedAccountIDs]);
  if (targetAccount.UserConnectedAccountID?.trim()) {
    nextBoundConnectedIds.Add(targetAccount.UserConnectedAccountID.trim());
  }
  const nextUnbound = access.UnboundConnectedAccounts.filter(
    (h) => !UUIDsEqual(h.AccountID, targetAccount.ID),
  );
  const nextBoundCount =
    targetAccount.UserConnectedAccountID?.trim()
      ? access.BoundConnectedAccountCount + 1
      : access.BoundConnectedAccountCount;

  return {
    Access: {
      ...access,
      AccessibleAccounts: nextAccessible,
      AccessibleAccountIDs: nextAccessibleIds,
      BoundConnectedAccountIDs: nextBoundConnectedIds,
      UnboundConnectedAccounts: nextUnbound,
      BoundConnectedAccountCount: nextBoundCount,
      FailClosedAllConnectedUnbound: false,
      HasRestrictedAccounts: nextAccessible.length < access.AllUserAccounts.length,
      BindingDenial: null,
    },
    AuthorizedSharedThread: null,
  };
}

/**
 * Interception Point A (Read): enforces Agent Inbox Binding inside a protected Inbox entity's
 * `InnerLoad` / `Load`.
 *
 * - Runs pre-load fail-closed check (immediately throws {@link AgentInboxBindingError} before
 *   touching the DB when the agent has zero bound connected accounts).
 * - When the agent is partially bound (e.g. bound to M365 only, not Gmail), verifies the
 *   loaded record's owning `AccountID` (or `ThreadID -> AccountID` for `MJ: Inbox Entity Links`),
 *   clears every in-memory field on `entity` if unbound, and throws {@link AgentInboxBindingError}.
 */
export async function EnforceAgentInboxDirectLoad(
  entity: BaseEntity,
  entityName: InboxAgentBindingProtectedEntityName,
  loadFn: () => Promise<boolean>,
): Promise<boolean> {
  const evalResult = await EvaluateActiveAgentInboxAccess(
    entityName,
    entity.ContextCurrentUser,
    entity.ProviderToUse,
  );
  if (!evalResult.Enforced) {
    return loadFn();
  }

  const loaded = await loadFn();
  if (!loaded) {
    return false;
  }

  // Block agent direct Load of Untrusted / Quarantined messages regardless of account bindings
  if (entityName === 'MJ: Inbox Messages' && isUntrustedOrQuarantinedMessageRow(entity)) {
    clearEntityFieldsFailClosed(entity);
    throw new AgentInboxBindingError({
      AgentID: evalResult.Frame.AgentID,
      AgentName: evalResult.Frame.AgentName,
      EntityName: entityName,
      Denial: buildFallbackDenial(
        evalResult.Frame.AgentID,
        'Agents cannot read Untrusted or Quarantined Inbox messages directly. Use Get Untrusted Inbox Summary for facts-only metadata.',
      ),
    });
  }

  if (!hasRestrictedInboxAccounts(evalResult.Access) || entityName === 'MJ: Inbox Rules') {
    return true;
  }

  if (matchesSharedThreadScope(entityName, entity, evalResult.AuthorizedSharedThread, false)) {
    return true;
  }

  const recordAccountId = await resolveRecordAccountId(
    entity,
    entityName,
    evalResult.Provider,
    evalResult.User,
  );
  if (!recordAccountId || !evalResult.Access.AccessibleAccountIDs.Has(recordAccountId)) {
    clearEntityFieldsFailClosed(entity);
    throw new AgentInboxBindingError({
      AgentID: evalResult.Frame.AgentID,
      AgentName: evalResult.Frame.AgentName,
      EntityName: entityName,
      Denial: buildDenialForAccountId(evalResult.Frame, evalResult.Access, recordAccountId),
    });
  }
  return true;
}

/**
 * Interception Point A (Write): enforces Agent Inbox Binding inside a protected Inbox entity's
 * `Save` and `Delete` so an unbound agent cannot create, update, or delete records belonging
 * to unbound connected Inbox accounts.
 */
export async function EnforceAgentInboxDirectWrite(
  entity: BaseEntity,
  entityName: InboxAgentBindingProtectedEntityName,
): Promise<void> {
  const evalResult = await EvaluateActiveAgentInboxAccess(
    entityName,
    entity.ContextCurrentUser,
    entity.ProviderToUse,
  );
  if (!evalResult.Enforced) {
    return;
  }
  if (entityName === 'MJ: Inbox Messages' && isUntrustedOrQuarantinedMessageRow(entity)) {
    throw new AgentInboxBindingError({
      AgentID: evalResult.Frame.AgentID,
      AgentName: evalResult.Frame.AgentName,
      EntityName: entityName,
      Denial: buildFallbackDenial(
        evalResult.Frame.AgentID,
        'Agents cannot mutate Untrusted or Quarantined Inbox messages.',
      ),
    });
  }
  if (!hasRestrictedInboxAccounts(evalResult.Access) || entityName === 'MJ: Inbox Rules') {
    return;
  }
  if (matchesSharedThreadScope(entityName, entity, evalResult.AuthorizedSharedThread, true)) {
    return;
  }
  const recordAccountId = await resolveRecordAccountId(
    entity,
    entityName,
    evalResult.Provider,
    evalResult.User,
  );
  if (!recordAccountId || !evalResult.Access.AccessibleAccountIDs.Has(recordAccountId)) {
    throw new AgentInboxBindingError({
      AgentID: evalResult.Frame.AgentID,
      AgentName: evalResult.Frame.AgentName,
      EntityName: entityName,
      Denial: buildDenialForAccountId(evalResult.Frame, evalResult.Access, recordAccountId),
    });
  }
}

function isUntrustedOrQuarantinedMessageRow(row: unknown): boolean {
  const trustState = extractRowStringField(row, 'TrustState');
  if (!trustState) return false;
  const lower = trustState.trim().toLowerCase();
  return lower === 'untrusted' || lower === 'quarantined';
}

function buildTrustedMessageSqlPredicate(): string {
  return "(TrustState IS NULL OR TrustState NOT IN ('Untrusted', 'Quarantined'))";
}

function hasRestrictedInboxAccounts(access: AgentAccessibleInboxAccountsResult): boolean {
  if (typeof access.HasRestrictedAccounts === 'boolean') {
    return access.HasRestrictedAccounts;
  }
  return access.UnboundConnectedAccounts.length > 0 || access.AccessibleAccounts.length < access.AllUserAccounts.length;
}

async function resolveRecordAccountId(
  row: unknown,
  entityName: InboxAgentBindingProtectedEntityName,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<string | null> {
  if (entityName === 'MJ: Inbox Accounts') {
    return extractRowStringField(row, 'ID');
  }
  if (entityName === 'MJ: Inbox Threads' || entityName === 'MJ: Inbox Messages') {
    return extractRowStringField(row, 'AccountID');
  }
  if (entityName === 'MJ: Inbox Entity Links') {
    const threadId = extractRowStringField(row, 'ThreadID');
    return resolveThreadAccountId(provider, user, threadId);
  }
  return null;
}

/**
 * Server-side `PreRunView` hook enforcing Agent Inbox Binding across `RunView`, `RunViews`,
 * `RunViewsWithCacheCheck`, `Get Records`, `Scoped Search`, and `FullTextSearch`.
 */
export const InboxAgentBindingPreRunViewHook: PreRunViewHook = async (
  params,
  contextUser,
  provider,
) => {
  const frame = AgentExecutionContext.Instance.GetCurrent();
  if (!frame) {
    return params;
  }
  if (isServerSystemUser(contextUser)) {
    return params;
  }
  const effectiveUser = contextUser ?? frame.ContextUser ?? null;
  if (isServerSystemUser(effectiveUser)) {
    return params;
  }
  const effectiveProvider = resolveMetadataProvider(provider, effectiveUser);
  const protectedEntity = await resolveEntityNameFromRunViewParams(params, effectiveProvider, effectiveUser);
  if (!protectedEntity) {
    return params;
  }

  const evalResult = await EvaluateActiveAgentInboxAccess(protectedEntity, effectiveUser, effectiveProvider);
  if (!evalResult.Enforced) {
    return params;
  }

  const extraFilter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined;
  const targetedUnbound = findExplicitlyTargetedUnboundAccountId(
    protectedEntity,
    extraFilter,
    evalResult.Access,
  );
  if (targetedUnbound) {
    throw new AgentInboxBindingError({
      AgentID: evalResult.Frame.AgentID,
      AgentName: evalResult.Frame.AgentName,
      EntityName: protectedEntity,
      Denial: buildDenialForAccountId(evalResult.Frame, evalResult.Access, targetedUnbound),
    });
  }

  let nextParams = params;
  if (hasRestrictedInboxAccounts(evalResult.Access)) {
    const predicate = buildAccountScopeSqlPredicate(
      protectedEntity,
      evalResult.Provider,
      evalResult.Access.AccessibleAccountIDs,
      evalResult.AuthorizedSharedThread,
    );
    if (predicate) {
      nextParams = AttachServerSecurityPredicate(nextParams, predicate);
    }
  }
  if (protectedEntity === 'MJ: Inbox Messages') {
    nextParams = AttachServerSecurityPredicate(nextParams, buildTrustedMessageSqlPredicate());
  }

  const decision: StoredPreRunViewDecision = {
    EntityName: protectedEntity,
    Frame: evalResult.Frame,
    Access: evalResult.Access,
    AuthorizedSharedThread: evalResult.AuthorizedSharedThread,
    User: evalResult.User,
    Provider: evalResult.Provider,
  };
  const accessMap = getPreRunViewAccessMap();
  accessMap.set(params, decision);
  if (nextParams !== params) {
    accessMap.set(nextParams, decision);
  }
  return nextParams;
};

/**
 * Defense-in-depth `PostRunView` hook verifying returned Inbox rows against the active agent's
 * bound account set (covers cache hits, `MJ: Inbox Entity Links`, and non-SQL providers without
 * mutating frozen cache arrays).
 */
export const InboxAgentBindingPostRunViewHook: PostRunViewHook = async (
  params,
  results,
  contextUser,
  provider,
) => {
  const frame = AgentExecutionContext.Instance.GetCurrent();
  if (!frame) {
    return results;
  }
  if (isServerSystemUser(contextUser)) {
    return results;
  }
  const accessMap = getPreRunViewAccessMap();
  const cached = accessMap.get(params);
  accessMap.delete(params);

  let decision = cached;
  if (!decision) {
    const effectiveUser = contextUser ?? frame.ContextUser ?? null;
    if (isServerSystemUser(effectiveUser)) {
      return results;
    }
    const effectiveProvider = resolveMetadataProvider(provider, effectiveUser);
    const protectedEntity = await resolveEntityNameFromRunViewParams(params, effectiveProvider, effectiveUser);
    if (!protectedEntity) {
      return results;
    }
    const evalResult = await EvaluateActiveAgentInboxAccess(protectedEntity, effectiveUser, effectiveProvider);
    if (!evalResult.Enforced) {
      return results;
    }
    decision = {
      EntityName: protectedEntity,
      Frame: evalResult.Frame,
      Access: evalResult.Access,
      AuthorizedSharedThread: evalResult.AuthorizedSharedThread,
      User: evalResult.User,
      Provider: evalResult.Provider,
    };
  }

  if (
    decision.EntityName === 'MJ: Inbox Rules' ||
    !results?.Success ||
    !Array.isArray(results.Results) ||
    results.Results.length === 0
  ) {
    return results;
  }

  const needsAccountFilter = hasRestrictedInboxAccounts(decision.Access);
  const needsTrustFilter = decision.EntityName === 'MJ: Inbox Messages';
  if (!needsAccountFilter && !needsTrustFilter) {
    return results;
  }

  let filtered: unknown[] = needsAccountFilter
    ? await filterRowsByAccessibleAccounts(
        decision.EntityName,
        results.Results,
        decision.Access.AccessibleAccountIDs,
        decision.AuthorizedSharedThread,
        decision.Provider,
        decision.User,
      )
    : results.Results;
  if (needsTrustFilter) {
    filtered = filtered.filter((row) => !isUntrustedOrQuarantinedMessageRow(row));
  }
  if (filtered.length === results.Results.length) {
    return results;
  }
  return {
    ...results,
    Results: filtered,
    RowCount: filtered.length,
    TotalRowCount: Math.min(results.TotalRowCount ?? filtered.length, filtered.length),
  };
};

async function filterRowsByAccessibleAccounts(
  entityName: InboxAgentBindingProtectedEntityName,
  rows: readonly unknown[],
  accessibleAccountIds: UUIDSet,
  sharedScope: AuthorizedSharedThreadScope | null,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<unknown[]> {
  if (entityName === 'MJ: Inbox Entity Links') {
    const threadIds = rows
      .map((r) => extractRowStringField(r, 'ThreadID'))
      .filter((id): id is string => Boolean(id));
    const accountByThreadId = await resolveThreadAccountIdsBatch(provider, user, threadIds);
    return rows.filter((row) => {
      if (matchesSharedThreadScope(entityName, row, sharedScope, false)) {
        return true;
      }
      const threadId = extractRowStringField(row, 'ThreadID');
      const accountId = threadId ? accountByThreadId.Get(threadId) : undefined;
      return Boolean(accountId && accessibleAccountIds.Has(accountId));
    });
  }

  const accountField = entityName === 'MJ: Inbox Accounts' ? 'ID' : 'AccountID';
  return rows.filter((row) => {
    if (matchesSharedThreadScope(entityName, row, sharedScope, false)) {
      return true;
    }
    const accountId = extractRowStringField(row, accountField);
    return Boolean(accountId && accessibleAccountIds.Has(accountId));
  });
}

/**
 * Registers the Entity-Layer Agent Inbox Binding Guard hooks (`PreRunView`, `PostRunView`,
 * `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity`) across
 * all protected personal Inbox entities. Safe to call repeatedly (idempotent).
 */
export function RegisterInboxAgentBindingEntityGuard(): void {
  for (const entityName of INBOX_AGENT_BINDING_PROTECTED_ENTITIES) {
    RegisterPostRunViewProtectedEntity(entityName);
    RegisterEntitySingleRecordReadChecker(
      entityName,
      async (provider, contextUser, _entityName, record) => {
        const evalResult = await EvaluateActiveAgentInboxAccess(entityName, contextUser, provider);
        if (!evalResult.Enforced) {
          return true;
        }
        if (entityName === 'MJ: Inbox Messages' && isUntrustedOrQuarantinedMessageRow(record)) {
          return false;
        }
        if (!hasRestrictedInboxAccounts(evalResult.Access) || entityName === 'MJ: Inbox Rules') {
          return true;
        }
        if (matchesSharedThreadScope(entityName, record, evalResult.AuthorizedSharedThread, false)) {
          return true;
        }
        const recordAccountId = await resolveRecordAccountId(
          record,
          entityName,
          evalResult.Provider,
          evalResult.User,
        );
        return Boolean(recordAccountId && evalResult.Access.AccessibleAccountIDs.Has(recordAccountId));
      },
    );
  }

  const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
  if (!preHooks.includes(InboxAgentBindingPreRunViewHook)) {
    RegisterDataHook('PreRunView', InboxAgentBindingPreRunViewHook);
  }
  const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
  if (!postHooks.includes(InboxAgentBindingPostRunViewHook)) {
    RegisterDataHook('PostRunView', InboxAgentBindingPostRunViewHook);
  }

  const store = GetGlobalObjectStore();
  if (store) {
    store[GUARD_HOOKS_REGISTERED_KEY] = true;
  }
}
