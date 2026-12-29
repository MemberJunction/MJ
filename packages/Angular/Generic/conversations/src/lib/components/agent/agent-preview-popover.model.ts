import {
  ParseStrictBindingAllowedScopes,
  SummarizeScopeSelection,
  type ConnectedAccountScopeItem,
} from '@memberjunction/connected-accounts-core';
import type {
  ConnectedAccountFieldSchema,
  ConnectedAccountOAuthConfig,
  MJAIAgentEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';

/** Hover-intent delay in milliseconds before opening the agent preview card on mouse hover. */
export const AGENT_PREVIEW_HOVER_OPEN_DELAY_MS = 180; // 180ms hover-intent delay balances responsiveness with anti-flicker
/** Hover-close grace period in milliseconds so the pointer can cross from trigger to card without closing. */
export const AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS = 250; // 250ms grace timer eliminates the hover-gap disappearing card bug
/** Open delay in milliseconds when triggered via keyboard focus on an @Agent chip or agent header. */
export const AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS = 0; // Immediate display on keyboard focus for responsive keyboard navigation
/** Default Font Awesome icon class used when an agent has no custom icon configured. */
export const DEFAULT_AGENT_PREVIEW_ICON_CLASS = 'fa-solid fa-robot';
/** Default Font Awesome icon class used when a connected account type lacks a custom icon. */
export const DEFAULT_ACCOUNT_PREVIEW_ICON_CLASS = 'fa-solid fa-plug';

/** Binding state for a single user connected account relative to the previewed agent. */
export type AgentPreviewBindingStatus = 'bound' | 'paused' | 'not-bound';

/** Action payload emitted when the user clicks Configure Bindings or Agent Settings in the preview card. */
export interface AgentPreviewActionEvent {
  AgentID: string;
  AgentName: string;
}

/** Single connected-account binding row displayed inside the agent hover preview card. */
export interface AgentPreviewAccountBindingItem {
  AccountID: string;
  ProviderName: string;
  AccountLabel: string | null;
  IdentitySummary: string;
  IconClass: string;
  LogoURL: string | null;
  BindingStatus: AgentPreviewBindingStatus;
  ScopeBadgeText: string | null;
  StatusSummaryText: string;
}

/** Live per-user preview summary rendered inside `<mj-agent-preview-popover>`. */
export interface AgentPreviewSummary {
  AgentID: string;
  Name: string;
  Status: MJAIAgentEntity['Status'] | null;
  Description: string | null;
  IconClass: string;
  LogoURL: string | null;
  AccountBindings: readonly AgentPreviewAccountBindingItem[];
  BoundAccountCount: number;
  TotalAccountCount: number;
}

/** Read-only `ResultType: 'simple'` projection for `MJ: AI Agents`. */
export interface SimpleAgentPreviewRow {
  ID: string;
  Name: string | null;
  Description: string | null;
  Status: MJAIAgentEntity['Status'] | null;
  IconClass: string | null;
  LogoURL: string | null;
}

/** Read-only `ResultType: 'simple'` projection for `MJ: User Connected Account Types`. */
export interface SimpleConnectedAccountTypePreviewRow {
  ID: string;
  Name: string | null;
  Code: string | null;
  IconClass: string | null;
  LogoURL: string | null;
  OAuthConfigJSON: string | null;
  FieldSchemaJSON: string | null;
}

/** Read-only `ResultType: 'simple'` projection for `MJ: User Connected Accounts`. */
export interface SimpleConnectedAccountPreviewRow {
  ID: string;
  TypeID: string | null;
  Type: string | null;
  Label: string | null;
  ExternalEmail: string | null;
  DisplayName: string | null;
  ExternalAccountID: string | null;
  Status: string | null;
}

/** Read-only `ResultType: 'simple'` projection for `MJ: User Connected Account Bindings`. */
export interface SimpleConnectedAccountBindingPreviewRow {
  ID: string;
  UserConnectedAccountID: string;
  TargetEntityID: string | null;
  TargetEntity: string | null;
  TargetRecordID: string;
  IsEnabled: boolean | number | null;
  AllowedScopesJSON: string | null;
}

/** Field projection list for `MJ: AI Agents` preview reads. */
export const AGENT_PREVIEW_FIELDS: readonly string[] = [
  'ID',
  'Name',
  'Description',
  'Status',
  'IconClass',
  'LogoURL',
];

/** Field projection list for `MJ: User Connected Account Types` preview reads. */
export const ACCOUNT_TYPE_PREVIEW_FIELDS: readonly string[] = [
  'ID',
  'Name',
  'Code',
  'IconClass',
  'LogoURL',
  'OAuthConfigJSON',
  'FieldSchemaJSON',
];

/** Field projection list for `MJ: User Connected Accounts` preview reads. */
export const CONNECTED_ACCOUNT_PREVIEW_FIELDS: readonly string[] = [
  'ID',
  'TypeID',
  'Type',
  'Label',
  'ExternalEmail',
  'DisplayName',
  'ExternalAccountID',
  'Status',
];

/** Field projection list for `MJ: User Connected Account Bindings` preview reads. */
export const CONNECTED_ACCOUNT_BINDING_PREVIEW_FIELDS: readonly string[] = [
  'ID',
  'UserConnectedAccountID',
  'TargetEntityID',
  'TargetEntity',
  'TargetRecordID',
  'IsEnabled',
  'AllowedScopesJSON',
];

/** Normalizes a Font Awesome icon class string, adding `fa-solid` when only an icon token is stored. */
export function NormalizeAgentPreviewIconClass(
  raw: string | null | undefined,
  fallback: string = DEFAULT_AGENT_PREVIEW_ICON_CLASS
): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return fallback;
  }
  if (!/^[a-zA-Z0-9_\s-]+$/.test(trimmed)) {
    return fallback;
  }
  if (
    trimmed.includes('fa-') &&
    !/\b(fa-solid|fa-regular|fa-light|fa-thin|fa-duotone|fa-brands|fa-sharp|fas|far|fab|fal|fat|fad)\b/.test(trimmed)
  ) {
    return `fa-solid ${trimmed}`;
  }
  return trimmed;
}

/** Validates that a logo or avatar URL uses an allowed scheme (`https:`, `http:`, relative `/`, or `data:image/`). */
export function SanitizeAgentPreviewImageUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return null;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/')) {
    return trimmed;
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
        return trimmed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** Extracts available OAuth/permission scopes from an account type's JSON configuration. */
export function ExtractPreviewAvailableScopes(
  typeRow: SimpleConnectedAccountTypePreviewRow | null | undefined
): ConnectedAccountScopeItem[] {
  if (!typeRow) {
    return [];
  }
  const oauthCfg = typeRow.OAuthConfigJSON
    ? SafeJSONParse<ConnectedAccountOAuthConfig>(typeRow.OAuthConfigJSON)
    : null;
  const fieldSchema = typeRow.FieldSchemaJSON
    ? SafeJSONParse<ConnectedAccountFieldSchema>(typeRow.FieldSchemaJSON)
    : null;
  const rawOptions = oauthCfg?.availableScopes ?? fieldSchema?.availableScopes ?? [];
  const scopes: ConnectedAccountScopeItem[] = [];
  for (const opt of rawOptions) {
    const code = typeof opt?.scope === 'string' ? opt.scope.trim() : '';
    if (!code) {
      continue;
    }
    scopes.push({
      Scope: code,
      Label: typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim() : code,
      Description: typeof opt.description === 'string' ? opt.description : null,
    });
  }
  return scopes;
}

function bindingMatchesAgent(
  binding: SimpleConnectedAccountBindingPreviewRow,
  aiAgentsEntityId: string | null,
  agentId: string
): boolean {
  if (!UUIDsEqual(binding.TargetRecordID, agentId)) {
    return false;
  }
  if (aiAgentsEntityId && binding.TargetEntityID && UUIDsEqual(binding.TargetEntityID, aiAgentsEntityId)) {
    return true;
  }
  return binding.TargetEntity?.trim().toLowerCase() === 'mj: ai agents';
}

function formatCompactScopeBadge(
  allowedScopesJson: string | null,
  availableScopes: readonly ConnectedAccountScopeItem[]
): string {
  const parsed = ParseStrictBindingAllowedScopes(allowedScopesJson);
  const summary = SummarizeScopeSelection(
    parsed.Valid ? parsed.Scopes : [],
    availableScopes,
    !parsed.Valid
  );
  switch (summary.Mode) {
    case 'invalid':
      return 'Invalid scopes';
    case 'none':
      return summary.TotalCount > 0 ? `0/${summary.TotalCount} scopes` : 'No scopes';
    case 'custom':
      return `${summary.SelectedCount}/${summary.TotalCount} scopes`;
    case 'all':
      return summary.TotalCount > 0
        ? `${summary.TotalCount}/${summary.TotalCount} scopes`
        : 'All scopes';
    default:
      return summary.BadgeText;
  }
}

function bindingSortRank(status: AgentPreviewBindingStatus): number {
  switch (status) {
    case 'bound':
      return 0;
    case 'paused':
      return 1;
    case 'not-bound':
      return 2;
    default:
      return 3;
  }
}

/**
 * Pure L0 builder mapping a user's connected accounts and bindings onto clean, sorted
 * per-account preview rows for a target AI agent (Bound -> Paused -> Not bound).
 */
export function BuildAgentPreviewAccountBindings(params: {
  AgentID: string;
  AiAgentsEntityID: string | null;
  AccountTypes: readonly SimpleConnectedAccountTypePreviewRow[];
  Accounts: readonly SimpleConnectedAccountPreviewRow[];
  Bindings: readonly SimpleConnectedAccountBindingPreviewRow[];
}): AgentPreviewAccountBindingItem[] {
  const typeById = new UUIDMap<SimpleConnectedAccountTypePreviewRow>();
  for (const typeRow of params.AccountTypes) {
    if (typeRow.ID) {
      typeById.Set(typeRow.ID, typeRow);
    }
  }
  const bindingsByAccount = GroupByUUID(params.Bindings, (row) => row.UserConnectedAccountID);

  const items: AgentPreviewAccountBindingItem[] = params.Accounts.map((account) => {
    const typeRow = account.TypeID ? (typeById.Get(account.TypeID) ?? null) : null;
    const providerName = typeRow?.Name?.trim() || account.Type?.trim() || 'Connected Account';
    const accountLabel = account.Label?.trim() || null;
    const identitySummary =
      account.ExternalEmail?.trim() ||
      account.DisplayName?.trim() ||
      account.ExternalAccountID?.trim() ||
      'Personal account';

    const accountBindings = bindingsByAccount.Get(account.ID) ?? [];
    const matchingBinding =
      accountBindings.find((b) => bindingMatchesAgent(b, params.AiAgentsEntityID, params.AgentID)) ?? null;

    if (!matchingBinding) {
      return {
        AccountID: account.ID,
        ProviderName: providerName,
        AccountLabel: accountLabel,
        IdentitySummary: identitySummary,
        IconClass: NormalizeAgentPreviewIconClass(typeRow?.IconClass, DEFAULT_ACCOUNT_PREVIEW_ICON_CLASS),
        LogoURL: SanitizeAgentPreviewImageUrl(typeRow?.LogoURL),
        BindingStatus: 'not-bound',
        ScopeBadgeText: null,
        StatusSummaryText: 'Not bound',
      };
    }

    const availableScopes = ExtractPreviewAvailableScopes(typeRow);
    const scopeBadgeText = formatCompactScopeBadge(matchingBinding.AllowedScopesJSON, availableScopes);
    const isEnabled = Boolean(matchingBinding.IsEnabled);
    const bindingStatus: AgentPreviewBindingStatus = isEnabled ? 'bound' : 'paused';
    const statusLabel = isEnabled ? 'Bound' : 'Paused';

    return {
      AccountID: account.ID,
      ProviderName: providerName,
      AccountLabel: accountLabel,
      IdentitySummary: identitySummary,
      IconClass: NormalizeAgentPreviewIconClass(typeRow?.IconClass, DEFAULT_ACCOUNT_PREVIEW_ICON_CLASS),
      LogoURL: SanitizeAgentPreviewImageUrl(typeRow?.LogoURL),
      BindingStatus: bindingStatus,
      ScopeBadgeText: scopeBadgeText,
      StatusSummaryText: `${statusLabel} (${scopeBadgeText})`,
    };
  });

  return items.sort(
    (a, b) =>
      bindingSortRank(a.BindingStatus) - bindingSortRank(b.BindingStatus) ||
      a.ProviderName.localeCompare(b.ProviderName)
  );
}

/**
 * Builds an instant optimistic summary from cached agent metadata (or trigger label) so the
 * hover card header renders immediately while live connected-account bindings load.
 */
export function BuildOptimisticAgentPreviewSummary(params: {
  AgentID: string;
  FallbackName?: string | null;
  CachedAgent?: Partial<SimpleAgentPreviewRow> | null;
}): AgentPreviewSummary {
  const cached = params.CachedAgent ?? null;
  const name = cached?.Name?.trim() || params.FallbackName?.trim() || 'AI Agent';
  return {
    AgentID: params.AgentID,
    Name: name,
    Status: cached?.Status ?? 'Active',
    Description: cached?.Description?.trim() || null,
    IconClass: NormalizeAgentPreviewIconClass(cached?.IconClass),
    LogoURL: SanitizeAgentPreviewImageUrl(cached?.LogoURL),
    AccountBindings: [],
    BoundAccountCount: 0,
    TotalAccountCount: 0,
  };
}
