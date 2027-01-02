import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  ParseBindingAllowedScopesStrict,
  type MJInboxAccountEntity,
  type MJInboxChannelTypeEntity,
  type MJUserConnectedAccountBindingEntity,
  type MJUserConnectedAccountEntity,
  type MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';

const AI_AGENTS_ENTITY_NAME = 'MJ: AI Agents';
const USER_CONNECTED_ACCOUNT_BINDINGS_ENTITY_NAME = 'MJ: User Connected Account Bindings';
const USER_CONNECTED_ACCOUNTS_ENTITY_NAME = 'MJ: User Connected Accounts';
const USER_CONNECTED_ACCOUNT_TYPES_ENTITY_NAME = 'MJ: User Connected Account Types';
const INBOX_CHANNEL_TYPES_ENTITY_NAME = 'MJ: Inbox Channel Types';

/** Descriptor of an active connected Inbox account that the calling AI agent is not bound to. */
export interface UnboundInboxAccountHint {
  /** `MJ: Inbox Accounts.ID`. */
  AccountID: string;
  /** `MJ: User Connected Accounts.ID`. */
  ConnectedAccountID: string;
  /** Human-readable provider name (for example `Microsoft 365`, `Google`, `Slack`). */
  ProviderName: string;
  /** Canonical connected-account type code / slug (for example `microsoft365`, `google`, `slack`). */
  AccountTypeCode: string | null;
  /** Human-readable Inbox account display label. */
  DisplayLabel: string;
  /** Channel driver class backing this Inbox account (for example `OutlookGraph`, `TeamsDelegatedChat`). */
  DriverClass: string | null;
}

/**
 * Structured binding denial returned when an AI agent lacks an active per-user
 * `MJ: User Connected Account Bindings` grant for one or more connected Inbox accounts.
 * Compatible with MJ `#8302` (`AGENT_NOT_BOUND`) and `#8305` (`RecordDeterministicBindingRequestFromAction`).
 */
export interface InboxAgentBindingDenial {
  ErrorCode: 'AGENT_NOT_BOUND';
  AgentID: string;
  ErrorMessage: string;
  UnboundAccounts: UnboundInboxAccountHint[];
  PrimaryAccountTypeCode: string | null;
  PrimaryConnectedAccountID: string | null;
  RequiredScopes: string[];
}

/** Result of resolving which `MJ: Inbox Accounts` a human or AI agent caller may access. */
export interface AgentAccessibleInboxAccountsResult {
  /** `null` for human callers; trimmed agent ID when evaluated for an AI agent. */
  AgentID: string | null;
  /** All active user-accessible `MJ: Inbox Accounts` visible to the calling human user. */
  AllUserAccounts: MJInboxAccountEntity[];
  /** Subset of `AllUserAccounts` accessible to this caller (equals `AllUserAccounts` when `AgentID === null`). */
  AccessibleAccounts: MJInboxAccountEntity[];
  /** O(1) lookup set of accessible `MJ: Inbox Accounts.ID` values. */
  AccessibleAccountIDs: UUIDSet;
  /** O(1) lookup set of bound `MJ: User Connected Accounts.ID` values for `AgentID`. */
  BoundConnectedAccountIDs: UUIDSet;
  /** Active connected accounts (`UserConnectedAccountID != null`) that the agent is not bound to. */
  UnboundConnectedAccounts: UnboundInboxAccountHint[];
  /** Number of active connected accounts (`UserConnectedAccountID != null`) on the user's Inbox. */
  TotalConnectedAccountCount: number;
  /** Number of active connected accounts bound to `AgentID`. */
  BoundConnectedAccountCount: number;
  /**
   * True when `AgentID != null`, the user has >= 1 active connected Inbox account,
   * and the agent has ZERO bound connected accounts (strict fail-closed gate for `Search` / `ListThreads` / `SimulateTriagePlan`).
   */
  FailClosedAllConnectedUnbound: boolean;
  /** True whenever one or more user accounts are excluded for this agent (unbound OAuth OR another agent's dedicated AgentID mailbox). */
  HasRestrictedAccounts: boolean;
  /** Populated whenever `FailClosedAllConnectedUnbound` is true. */
  BindingDenial: InboxAgentBindingDenial | null;
}

type BindingRowProjection = Pick<
  MJUserConnectedAccountBindingEntity,
  'ID' | 'UserConnectedAccountID' | 'UserID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'IsEnabled' | 'AllowedScopesJSON'
>;

type ConnectedAccountProjection = Pick<
  MJUserConnectedAccountEntity,
  'ID' | 'TypeID' | 'Label' | 'DisplayName' | 'ExternalEmail' | 'Status'
>;

type ConnectedAccountTypeProjection = Pick<MJUserConnectedAccountTypeEntity, 'ID' | 'Name' | 'Code'>;

type ChannelTypeProjection = Pick<MJInboxChannelTypeEntity, 'ID' | 'Name' | 'DisplayName' | 'DriverClass'>;

const DRIVER_PROVIDER_FALLBACK: Readonly<
  Record<string, { ProviderName: string; AccountTypeCode: string; RequiredScopes: readonly string[] }>
> = Object.freeze({
  outlookgraph: {
    ProviderName: 'Microsoft 365',
    AccountTypeCode: 'microsoft365',
    RequiredScopes: ['Mail.ReadWrite'],
  },
  sharedmailbox: {
    ProviderName: 'Microsoft 365',
    AccountTypeCode: 'microsoft365',
    RequiredScopes: ['Mail.ReadWrite'],
  },
  teamsdelegatedchat: {
    ProviderName: 'Microsoft 365',
    AccountTypeCode: 'microsoft365',
    RequiredScopes: ['Chat.Read'],
  },
  teamsdelegatedchannels: {
    ProviderName: 'Microsoft 365',
    AccountTypeCode: 'microsoft365',
    RequiredScopes: ['Team.ReadBasic.All', 'ChannelMessage.Read.All'],
  },
  gmail: {
    ProviderName: 'Google',
    AccountTypeCode: 'google',
    RequiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  gmailgraph: {
    ProviderName: 'Google',
    AccountTypeCode: 'google',
    RequiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  gmailoauth: {
    ProviderName: 'Google',
    AccountTypeCode: 'google',
    RequiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  googlechat: {
    ProviderName: 'Google',
    AccountTypeCode: 'google',
    RequiredScopes: ['https://www.googleapis.com/auth/chat.messages.readonly'],
  },
  slack: {
    ProviderName: 'Slack',
    AccountTypeCode: 'slack',
    RequiredScopes: ['channels:read', 'channels:history'],
  },
});

const DRIVER_ACCEPTED_SCOPE_SUBSETS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  outlookgraph: ['mail.read', 'mail.readwrite', 'mail.send', 'calendars.read', 'calendars.readwrite'],
  sharedmailbox: [
    'mail.read',
    'mail.readwrite',
    'mail.send',
    'mail.read.shared',
    'mail.readwrite.shared',
    'mail.send.shared',
  ],
  teamsdelegatedchat: [
    'chat.read',
    'chat.readwrite',
    'chatmessage.send',
    'channelmessage.read.all',
    'channelmessage.send',
    'team.readbasic.all',
  ],
  teamsdelegatedchannels: [
    'team.readbasic.all',
    'channel.readbasic.all',
    'channelmessage.read.all',
    'channelmessage.send',
  ],
  gmail: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.send',
  ],
  gmailgraph: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.send',
  ],
  gmailoauth: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.send',
  ],
  googlechat: [
    'https://www.googleapis.com/auth/chat.messages.readonly',
    'https://www.googleapis.com/auth/chat.messages',
    'https://www.googleapis.com/auth/chat.messages.create',
    'https://www.googleapis.com/auth/chat.spaces.readonly',
    'https://www.googleapis.com/auth/chat.spaces',
  ],
  slack: ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'im:read', 'im:history', 'mpim:read', 'mpim:history'],
});

function normalizeAgentId(agentId: string | null | undefined): string | null {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function bindingMatchesAgent(
  binding: Pick<BindingRowProjection, 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID'>,
  agentsEntityId: string | null,
  agentId: string,
): boolean {
  if (!binding.TargetRecordID || !UUIDsEqual(binding.TargetRecordID, agentId)) {
    return false;
  }
  if (agentsEntityId && binding.TargetEntityID && UUIDsEqual(binding.TargetEntityID, agentsEntityId)) {
    return true;
  }
  if (binding.TargetEntity && binding.TargetEntity.trim().toLowerCase() === AI_AGENTS_ENTITY_NAME.toLowerCase()) {
    return true;
  }
  return false;
}

function mergeAllowedScopes(
  existing: readonly string[] | null | undefined,
  next: readonly string[] | null,
): readonly string[] | null {
  if (existing === undefined) {
    return next;
  }
  if (existing === null || next === null) {
    return null;
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const token of [...existing, ...next]) {
    const lower = token.trim().toLowerCase();
    if (lower && !seen.has(lower)) {
      seen.add(lower);
      merged.push(token.trim());
    }
  }
  return merged;
}

/**
 * Returns `true` when the binding's narrowed `AllowedScopesJSON` (or `null` = all scopes)
 * permits access to the Inbox channel driver. Fails closed on explicit empty scope lists `[]`.
 */
export function IsDriverPermittedByBindingScopes(
  driverClass: string | null | undefined,
  allowedScopes: readonly string[] | null,
): boolean {
  if (allowedScopes === null) {
    return true;
  }
  if (allowedScopes.length === 0) {
    return false;
  }
  const key = (driverClass ?? '').trim().toLowerCase();
  const driverScopes = DRIVER_ACCEPTED_SCOPE_SUBSETS[key];
  if (!driverScopes) {
    // Security (F-38): Fail closed for unknown/unlisted drivers whenever AllowedScopesJSON is narrowed.
    return false;
  }
  const allowedLower = new Set(allowedScopes.map((s) => s.trim().toLowerCase()));
  return driverScopes.some((s) => allowedLower.has(s));
}

/**
 * Return the minimum recommended OAuth scope tokens for a given channel driver class
 * so the `#8305` Binding Request Card requests accurate scopes.
 */
export function ResolveRequiredScopesForDriver(driverClass: string | null | undefined): string[] {
  const key = (driverClass ?? '').trim().toLowerCase();
  const entry = DRIVER_PROVIDER_FALLBACK[key];
  return entry ? [...entry.RequiredScopes] : [];
}

/**
 * Load all active, valid `MJ: User Connected Account Bindings` for `(user, agentId)`
 * keyed by `UserConnectedAccountID`. Strictly fail-closed: disabled rows (`IsEnabled !== true`),
 * non-agent polymorphic targets, mismatched owners, malformed `AllowedScopesJSON`, explicit empty
 * `[]` scope allowlists, and query errors all produce no grant.
 */
export async function LoadActiveAgentBindingsMap(
  provider: IMetadataProvider,
  user: UserInfo,
  agentId: string,
): Promise<UUIDMap<readonly string[] | null>> {
  const out = new UUIDMap<readonly string[] | null>();
  const normalizedAgent = normalizeAgentId(agentId);
  if (!normalizedAgent) {
    return out;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<BindingRowProjection>(
    {
      EntityName: USER_CONNECTED_ACCOUNT_BINDINGS_ENTITY_NAME,
      Fields: [
        'ID',
        'UserConnectedAccountID',
        'UserID',
        'TargetEntityID',
        'TargetEntity',
        'TargetRecordID',
        'IsEnabled',
        'AllowedScopesJSON',
      ],
      ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}'`,
      BypassCache: true,
      ResultType: 'simple',
    },
    user,
  );
  if (!res.Success) {
    return out;
  }

  const agentsEntityId = provider.EntityByName(AI_AGENTS_ENTITY_NAME)?.ID ?? null;
  for (const row of res.Results) {
    if (!row.UserConnectedAccountID || !row.UserID || !UUIDsEqual(row.UserID, user.ID)) {
      continue;
    }
    if (row.IsEnabled !== true) {
      continue;
    }
    if (!bindingMatchesAgent(row, agentsEntityId, normalizedAgent)) {
      continue;
    }
    const parsedScopes = ParseBindingAllowedScopesStrict(row.AllowedScopesJSON);
    if (!parsedScopes.Valid) {
      continue;
    }
    if (parsedScopes.Scopes !== null && parsedScopes.Scopes.length === 0) {
      continue;
    }
    const prev = out.Get(row.UserConnectedAccountID);
    out.Set(row.UserConnectedAccountID, mergeAllowedScopes(prev, parsedScopes.Scopes));
  }
  return out;
}

async function loadChannelTypesById(
  provider: IMetadataProvider,
  user: UserInfo,
  accounts: ReadonlyArray<MJInboxAccountEntity>,
): Promise<UUIDMap<ChannelTypeProjection>> {
  const out = new UUIDMap<ChannelTypeProjection>();
  const typeIds = [...new UUIDSet(accounts.map((a) => a.ChannelTypeID).filter(Boolean))];
  if (typeIds.length === 0) {
    return out;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const inList = typeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const res = await rv.RunView<ChannelTypeProjection>(
    {
      EntityName: INBOX_CHANNEL_TYPES_ENTITY_NAME,
      Fields: ['ID', 'Name', 'DisplayName', 'DriverClass'],
      ExtraFilter: `ID IN (${inList})`,
      ResultType: 'simple',
    },
    user,
  );
  if (res.Success) {
    for (const row of res.Results) {
      if (row.ID) out.Set(row.ID, row);
    }
  }
  return out;
}

async function loadConnectedAccountMetadata(
  provider: IMetadataProvider,
  user: UserInfo,
  connectedAccountIds: ReadonlyArray<string>,
): Promise<{
  AccountsById: UUIDMap<ConnectedAccountProjection>;
  TypesById: UUIDMap<ConnectedAccountTypeProjection>;
}> {
  const accountsById = new UUIDMap<ConnectedAccountProjection>();
  const typesById = new UUIDMap<ConnectedAccountTypeProjection>();
  const uniqueIds = [...new UUIDSet(connectedAccountIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { AccountsById: accountsById, TypesById: typesById };
  }

  const rv = RunView.FromMetadataProvider(provider);
  const acctIn = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const acctRes = await rv.RunView<ConnectedAccountProjection>(
    {
      EntityName: USER_CONNECTED_ACCOUNTS_ENTITY_NAME,
      Fields: ['ID', 'TypeID', 'Label', 'DisplayName', 'ExternalEmail', 'Status'],
      ExtraFilter: `ID IN (${acctIn})`,
      ResultType: 'simple',
    },
    user,
  );
  const typeIds = new UUIDSet();
  if (acctRes.Success) {
    for (const row of acctRes.Results) {
      if (row.ID) {
        accountsById.Set(row.ID, row);
        if (row.TypeID) typeIds.Add(row.TypeID);
      }
    }
  }

  if (typeIds.Size > 0) {
    const typeIn = [...typeIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const typeRes = await rv.RunView<ConnectedAccountTypeProjection>(
      {
        EntityName: USER_CONNECTED_ACCOUNT_TYPES_ENTITY_NAME,
        Fields: ['ID', 'Name', 'Code'],
        ExtraFilter: `ID IN (${typeIn})`,
        ResultType: 'simple',
      },
      user,
    );
    if (typeRes.Success) {
      for (const row of typeRes.Results) {
        if (row.ID) typesById.Set(row.ID, row);
      }
    }
  }

  return { AccountsById: accountsById, TypesById: typesById };
}

/**
 * Build structured {@link UnboundInboxAccountHint} entries for a set of connected Inbox accounts
 * that the calling agent lacks active per-user bindings for.
 */
export async function BuildUnboundAccountHints(
  provider: IMetadataProvider,
  user: UserInfo,
  unboundAccounts: ReadonlyArray<MJInboxAccountEntity>,
  preloadedChannelTypes?: UUIDMap<ChannelTypeProjection>,
): Promise<UnboundInboxAccountHint[]> {
  const connectedIds = unboundAccounts
    .map((a) => a.UserConnectedAccountID)
    .filter((id): id is string => Boolean(id && id.trim()));
  const [channelTypesById, connectedMeta] = await Promise.all([
    preloadedChannelTypes ? Promise.resolve(preloadedChannelTypes) : loadChannelTypesById(provider, user, unboundAccounts),
    loadConnectedAccountMetadata(provider, user, connectedIds),
  ]);

  const hints: UnboundInboxAccountHint[] = [];
  for (const acct of unboundAccounts) {
    const connectedId = acct.UserConnectedAccountID?.trim();
    if (!connectedId) {
      continue;
    }
    const channelType = channelTypesById.Get(acct.ChannelTypeID);
    const driverClass = channelType?.DriverClass?.trim() || null;
    const driverFallback = driverClass ? DRIVER_PROVIDER_FALLBACK[driverClass.toLowerCase()] : undefined;
    const uca = connectedMeta.AccountsById.Get(connectedId);
    const ucaType = uca?.TypeID ? connectedMeta.TypesById.Get(uca.TypeID) : undefined;

    const providerName =
      ucaType?.Name?.trim() ||
      driverFallback?.ProviderName ||
      channelType?.DisplayName?.trim() ||
      channelType?.Name?.trim() ||
      'Connected Account';
    const accountTypeCode = ucaType?.Code?.trim() || driverFallback?.AccountTypeCode || null;
    const displayLabel =
      acct.DisplayLabel?.trim() || uca?.Label?.trim() || uca?.DisplayName?.trim() || uca?.ExternalEmail?.trim() || providerName;

    hints.push({
      AccountID: acct.ID,
      ConnectedAccountID: connectedId,
      ProviderName: providerName,
      AccountTypeCode: accountTypeCode,
      DisplayLabel: displayLabel,
      DriverClass: driverClass,
    });
  }
  return hints;
}

/**
 * Build a standardized `AGENT_NOT_BOUND` {@link InboxAgentBindingDenial} payload matching
 * MemberJunction `#8302` / `#8305` so Loop Agents can immediately render an inline 1-click
 * Binding Request Card in Chat without leaking any message content.
 */
export function BuildAgentBindingDenial(
  agentId: string,
  unboundAccounts: ReadonlyArray<UnboundInboxAccountHint>,
): InboxAgentBindingDenial {
  const hints = [...unboundAccounts];
  const primary = hints[0] ?? null;
  const providerNames = [...new Set(hints.map((h) => h.ProviderName).filter(Boolean))];
  const providerSummary = providerNames.length > 0 ? providerNames.join(', ') : 'your connected account';
  const accountLabels = [...new Set(hints.map((h) => h.DisplayLabel).filter(Boolean))];
  const labelSuffix = accountLabels.length > 0 ? ` (${accountLabels.join(', ')})` : '';

  const requiredScopes: string[] = [];
  const seenScopes = new Set<string>();
  for (const hint of hints) {
    if (primary && !UUIDsEqual(hint.ConnectedAccountID, primary.ConnectedAccountID)) {
      continue;
    }
    for (const scope of ResolveRequiredScopesForDriver(hint.DriverClass)) {
      const lower = scope.toLowerCase();
      if (!seenScopes.has(lower)) {
        seenScopes.add(lower);
        requiredScopes.push(scope);
      }
    }
  }

  const errorMessage =
    `This agent does not have permission to access your connected ${providerSummary} Inbox account${hints.length === 1 ? '' : 's'}${labelSuffix}. ` +
    'Grant this agent access in Connected Accounts (or approve the inline binding request) and try again.';

  return {
    ErrorCode: 'AGENT_NOT_BOUND',
    AgentID: agentId,
    ErrorMessage: errorMessage,
    UnboundAccounts: hints,
    PrimaryAccountTypeCode: primary?.AccountTypeCode ?? null,
    PrimaryConnectedAccountID: primary?.ConnectedAccountID ?? null,
    RequiredScopes: requiredScopes,
  };
}

/**
 * Resolve which of the calling user's active `MJ: Inbox Accounts` are accessible to a human
 * (`agentId == null`) or AI agent (`agentId != null`) caller.
 */
export async function ResolveAgentAccessibleInboxAccountsFromList(
  provider: IMetadataProvider,
  user: UserInfo,
  agentId: string | null | undefined,
  allUserAccounts: ReadonlyArray<MJInboxAccountEntity>,
): Promise<AgentAccessibleInboxAccountsResult> {
  const normalizedAgent = normalizeAgentId(agentId);
  const allAccounts = [...allUserAccounts];

  if (!normalizedAgent) {
    return {
      AgentID: null,
      AllUserAccounts: allAccounts,
      AccessibleAccounts: allAccounts,
      AccessibleAccountIDs: new UUIDSet(allAccounts.map((a) => a.ID)),
      BoundConnectedAccountIDs: new UUIDSet(),
      UnboundConnectedAccounts: [],
      TotalConnectedAccountCount: allAccounts.filter((a) => Boolean(a.UserConnectedAccountID?.trim())).length,
      BoundConnectedAccountCount: 0,
      FailClosedAllConnectedUnbound: false,
      HasRestrictedAccounts: false,
      BindingDenial: null,
    };
  }

  const [bindingsByConnectedAccountId, channelTypesById] = await Promise.all([
    LoadActiveAgentBindingsMap(provider, user, normalizedAgent),
    loadChannelTypesById(provider, user, allAccounts),
  ]);

  const accessible: MJInboxAccountEntity[] = [];
  const unboundRaw: MJInboxAccountEntity[] = [];
  const boundConnectedAccountIds = new UUIDSet();
  let totalConnectedCount = 0;
  let boundConnectedCount = 0;

  for (const acct of allAccounts) {
    // Dedicated Agent-owned mailbox (InboxAccount.AgentID IS NOT NULL):
    // accessible ONLY to that exact agent (and its human owner when agentId is null).
    // NEVER accessible to any sibling agent owned by the same user!
    const owningAgentId = acct.AgentID?.trim() || null;
    if (owningAgentId) {
      if (UUIDsEqual(owningAgentId, normalizedAgent)) {
        accessible.push(acct);
      }
      continue;
    }

    const connectedId = acct.UserConnectedAccountID?.trim() || null;
    if (!connectedId) {
      accessible.push(acct);
      continue;
    }
    totalConnectedCount++;
    const allowedScopes = bindingsByConnectedAccountId.Get(connectedId);
    const channelType = channelTypesById.Get(acct.ChannelTypeID);
    const isPermitted =
      allowedScopes !== undefined &&
      IsDriverPermittedByBindingScopes(channelType?.DriverClass, allowedScopes);
    if (isPermitted) {
      accessible.push(acct);
      boundConnectedAccountIds.Add(connectedId);
      boundConnectedCount++;
    } else {
      unboundRaw.push(acct);
    }
  }

  const unboundHints =
    unboundRaw.length > 0
      ? await BuildUnboundAccountHints(provider, user, unboundRaw, channelTypesById)
      : [];
  const hasOwnAgentAccount = accessible.some((a) => Boolean(a.AgentID?.trim()));
  const failClosed = totalConnectedCount > 0 && boundConnectedCount === 0 && !hasOwnAgentAccount;
  const hasRestrictedAccounts = accessible.length < allAccounts.length;
  const bindingDenial = failClosed ? BuildAgentBindingDenial(normalizedAgent, unboundHints) : null;

  return {
    AgentID: normalizedAgent,
    AllUserAccounts: allAccounts,
    AccessibleAccounts: accessible,
    AccessibleAccountIDs: new UUIDSet(accessible.map((a) => a.ID)),
    BoundConnectedAccountIDs: boundConnectedAccountIds,
    UnboundConnectedAccounts: unboundHints,
    TotalConnectedAccountCount: totalConnectedCount,
    BoundConnectedAccountCount: boundConnectedCount,
    FailClosedAllConnectedUnbound: failClosed,
    HasRestrictedAccounts: hasRestrictedAccounts,
    BindingDenial: bindingDenial,
  };
}

/**
 * Evaluate the Layer 2 Connected Account Binding Gate for a single target `MJ: Inbox Accounts` row
 * (used by thread- and account-targeted operations: `GetThread`, `DraftReply`, `TriageThread`,
 * `ExplainThreadTriage`, `ExecuteProviderAction`, `SendOrReply`, `SendDraft`, `UpdateAccessibleThread`,
 * `AttachToRecord`, `SetThreadTags`).
 */
export async function EvaluateSingleInboxAccountBinding(
  provider: IMetadataProvider,
  user: UserInfo,
  account: MJInboxAccountEntity,
  agentId: string | null | undefined,
): Promise<{ Allowed: true } | { Allowed: false; Denial: InboxAgentBindingDenial }> {
  const normalizedAgent = normalizeAgentId(agentId);
  if (!normalizedAgent) {
    return { Allowed: true };
  }
  // Dedicated Agent-owned mailbox: strictly accessible ONLY to the owning agent (never sibling agents).
  const owningAgentId = account.AgentID?.trim() || null;
  if (owningAgentId) {
    if (UUIDsEqual(owningAgentId, normalizedAgent)) {
      return { Allowed: true };
    }
    return {
      Allowed: false,
      Denial: {
        ErrorCode: 'AGENT_NOT_BOUND',
        AgentID: normalizedAgent,
        ErrorMessage:
          `This agent does not have permission to access another agent's dedicated Inbox account ('${account.DisplayLabel || account.ID}').`,
        UnboundAccounts: [],
        PrimaryAccountTypeCode: null,
        PrimaryConnectedAccountID: null,
        RequiredScopes: [],
      },
    };
  }
  const connectedId = account.UserConnectedAccountID?.trim() || null;
  if (!connectedId) {
    return { Allowed: true };
  }

  const [bindingsByConnectedAccountId, channelTypesById] = await Promise.all([
    LoadActiveAgentBindingsMap(provider, user, normalizedAgent),
    loadChannelTypesById(provider, user, [account]),
  ]);

  const allowedScopes = bindingsByConnectedAccountId.Get(connectedId);
  const channelType = channelTypesById.Get(account.ChannelTypeID);
  const isPermitted =
    allowedScopes !== undefined &&
    IsDriverPermittedByBindingScopes(channelType?.DriverClass, allowedScopes);
  if (isPermitted) {
    return { Allowed: true };
  }

  const hints = await BuildUnboundAccountHints(provider, user, [account], channelTypesById);
  return {
    Allowed: false,
    Denial: BuildAgentBindingDenial(normalizedAgent, hints),
  };
}
