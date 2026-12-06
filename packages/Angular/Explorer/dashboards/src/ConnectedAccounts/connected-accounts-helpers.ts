import type {
    ConnectedAccountAuthFlow,
    ConnectedAccountFieldSchema,
    ConnectedAccountOAuthConfig,
    ConnectedAccountScopeOption,
    ConnectedAccountTypeCategory,
    ConnectedAccountTypeStatus,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { BoundNameList } from '../shared/agent-tool-validation';

/** Standard OAuth consent popup window width in CSS pixels. */
export const DEFAULT_OAUTH_POPUP_WIDTH_PX = 600;
/** Standard OAuth consent popup window height in CSS pixels. */
export const DEFAULT_OAUTH_POPUP_HEIGHT_PX = 720;
/** Milliseconds in one minute for human-readable token expiry formatting. */
const MS_PER_MINUTE = 60 * 1000;
/** Milliseconds in one hour for human-readable token expiry formatting. */
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** Milliseconds in one day for human-readable token expiry formatting. */
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Display order of connected account categories in the My Connected Accounts card grid. */
export const CONNECTED_ACCOUNT_CATEGORY_ORDER: readonly ConnectedAccountTypeCategory[] = [
    'Productivity',
    'Communication',
    'Meetings',
    'CRM',
    'Developer Tools',
    'Project Management',
    'Other',
] as const;

/** Catalog item combining `MJ: User Connected Account Types` metadata with live server OAuth/secret readiness. */
export interface ConnectedAccountTypeCatalogItem {
    TypeId: string;
    Name: string;
    Code: string;
    Category: ConnectedAccountTypeCategory;
    Description: string | null;
    IconClass: string | null;
    LogoURL: string | null;
    AuthFlow: ConnectedAccountAuthFlow;
    AllowMultiplePerUser: boolean;
    EnabledForOrg: boolean;
    Configured: boolean;
    Available: boolean;
    FieldSchema: ConnectedAccountFieldSchema | null;
    AvailableScopes: readonly ConnectedAccountScopeOption[];
    Status: ConnectedAccountTypeStatus;
}

/** Card view-model pairing one account type with the signed-in user's connected instances & binding count. */
export interface ConnectedAccountCardViewModel {
    Type: ConnectedAccountTypeCatalogItem;
    Accounts: MJUserConnectedAccountEntity[];
    ActiveAccounts: MJUserConnectedAccountEntity[];
    TotalBindingCount: number;
}

/** Category group rendered in the My Connected Accounts dashboard. */
export interface ConnectedAccountCategoryGroup {
    Category: ConnectedAccountTypeCategory;
    Cards: ConnectedAccountCardViewModel[];
}

/** Target option shown in the Access & Bindings drawer (either an AI Agent or an Application). */
export interface ConnectedAccountBindingTargetOption {
    EntityName: 'MJ: AI Agents' | 'MJ: Applications';
    EntityID: string;
    RecordID: string;
    Name: string;
    Subtitle: string | null;
    IconClass: string;
}

export type ConnectedAccountStatusFilter = 'all' | 'connected' | 'available';

/** Returns true when `authFlow` uses OAuth2 authorization-code popup sign-in. */
export function IsOAuthAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'OAuth2 PKCE' || authFlow === 'OAuth2';
}

/** Returns true when `authFlow` uses direct user-entered secret credentials (`FieldSchemaJSON`). */
export function IsSecretAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'API Key' || authFlow === 'Personal Access Token';
}

/** Formats a relative expiry string like `"Expires in 54m"`, `"Expires in 2h 15m"`, `"Expires in 3d"`, or `"Expired"`. */
export function FormatTokenExpiryRelative(
    expiresAt: Date | string | null | undefined,
    nowMs: number = Date.now()
): string | null {
    if (!expiresAt) {
        return null;
    }
    const expMs = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
    if (!Number.isFinite(expMs)) {
        return null;
    }
    const diffMs = expMs - nowMs;
    if (diffMs <= 0) {
        return 'Expired';
    }
    if (diffMs < MS_PER_MINUTE) {
        return 'Expires in <1m';
    }
    if (diffMs < MS_PER_HOUR) {
        const mins = Math.round(diffMs / MS_PER_MINUTE);
        return `Expires in ${mins}m`;
    }
    if (diffMs < MS_PER_DAY) {
        const hours = Math.floor(diffMs / MS_PER_HOUR);
        const mins = Math.round((diffMs % MS_PER_HOUR) / MS_PER_MINUTE);
        return mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`;
    }
    const days = Math.round(diffMs / MS_PER_DAY);
    return `Expires in ${days}d`;
}

/** Formats a concise human identity badge such as `"Connected as amith@bluecypress.io · Expires in 54m"`. */
export function FormatAccountIdentityBadge(
    account: Pick<MJUserConnectedAccountEntity, 'ExternalEmail' | 'DisplayName' | 'ExternalAccountID' | 'Status' | 'ExpiresAt'>,
    nowMs: number = Date.now()
): string {
    const identity =
        account.ExternalEmail?.trim() ||
        account.DisplayName?.trim() ||
        account.ExternalAccountID?.trim() ||
        'Personal account';
    const prefix = account.Status === 'Connected' ? `Connected as ${identity}` : `${account.Status}: ${identity}`;
    if (account.Status !== 'Connected') {
        return prefix;
    }
    const expiry = FormatTokenExpiryRelative(account.ExpiresAt, nowMs);
    return expiry ? `${prefix} · ${expiry}` : prefix;
}

/** Safely parses `MJUserConnectedAccountBindingEntity.AllowedScopesJSON` into a string array (empty => all scopes). */
export function ParseBindingAllowedScopes(raw: string | null | undefined): string[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim());
}

/**
 * Serializes selected binding scopes to `AllowedScopesJSON`.
 * - Pass `allowAllScopes = true` explicitly to emit `null` (all account scopes permitted).
 * - Otherwise emits a JSON array (including `'[]'` when empty = zero scopes permitted, never silently widening).
 */
export function SerializeBindingAllowedScopes(
    scopes: readonly string[],
    allowAllScopes: boolean = false
): string | null {
    if (allowAllScopes) {
        return null;
    }
    const unique = Array.from(new Set(scopes.map((s) => s.trim()).filter(Boolean)));
    return JSON.stringify(unique);
}

/** Client-side validation for `FieldSchemaJSON` forms before submitting to `/connect-secret`. */
export function ValidateSecretFormInputs(
    schema: ConnectedAccountFieldSchema | null,
    values: Readonly<Record<string, string>>
): string | null {
    if (!schema || !Array.isArray(schema.fields) || schema.fields.length === 0) {
        return 'This account type does not have a configured credential form schema.';
    }
    for (const field of schema.fields) {
        const val = (values[field.name] ?? '').trim();
        if (field.required && !val) {
            return `${field.label || field.name} is required.`;
        }
    }
    return null;
}

/** Filters and groups account type cards by `CONNECTED_ACCOUNT_CATEGORY_ORDER`. */
export function GroupConnectedAccountCards(
    types: readonly ConnectedAccountTypeCatalogItem[],
    accounts: readonly MJUserConnectedAccountEntity[],
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    options: {
        SearchText: string;
        CategoryFilter: string;
        StatusFilter: ConnectedAccountStatusFilter;
    }
): ConnectedAccountCategoryGroup[] {
    const accountsByType = new UUIDMap<MJUserConnectedAccountEntity[]>();
    for (const acct of accounts) {
        const list = accountsByType.Get(acct.TypeID) ?? [];
        list.push(acct);
        accountsByType.Set(acct.TypeID, list);
    }

    const bindingCountByAccount = new UUIDMap<number>();
    for (const binding of bindings) {
        if (binding.IsEnabled) {
            bindingCountByAccount.Set(
                binding.UserConnectedAccountID,
                (bindingCountByAccount.Get(binding.UserConnectedAccountID) ?? 0) + 1
            );
        }
    }

    const query = options.SearchText.trim().toLowerCase();
    const categoryFilter = options.CategoryFilter.trim().toLowerCase();

    const cardsByCategory = new Map<ConnectedAccountTypeCategory, ConnectedAccountCardViewModel[]>();
    for (const type of types) {
        if (type.Status !== 'Active') {
            continue;
        }
        const typeAccounts = accountsByType.Get(type.TypeId) ?? [];
        const activeAccounts = typeAccounts.filter((a) => a.Status === 'Connected');
        const totalBindings = activeAccounts.reduce(
            (sum, acct) => sum + (bindingCountByAccount.Get(acct.ID) ?? 0),
            0
        );

        if (categoryFilter && categoryFilter !== 'all' && type.Category.toLowerCase() !== categoryFilter) {
            continue;
        }
        if (options.StatusFilter === 'connected' && activeAccounts.length === 0) {
            continue;
        }
        if (options.StatusFilter === 'available' && !type.Available) {
            continue;
        }
        if (query) {
            const haystack = [
                type.Name,
                type.Code,
                type.Category,
                type.AuthFlow,
                type.Description ?? '',
                ...typeAccounts.map((a) => `${a.Label ?? ''} ${a.ExternalEmail ?? ''} ${a.DisplayName ?? ''}`),
            ]
                .join(' ')
                .toLowerCase();
            if (!haystack.includes(query)) {
                continue;
            }
        }

        const bucket = cardsByCategory.get(type.Category) ?? [];
        bucket.push({
            Type: type,
            Accounts: typeAccounts,
            ActiveAccounts: activeAccounts,
            TotalBindingCount: totalBindings,
        });
        cardsByCategory.set(type.Category, bucket);
    }

    const groups: ConnectedAccountCategoryGroup[] = [];
    for (const cat of CONNECTED_ACCOUNT_CATEGORY_ORDER) {
        const cards = cardsByCategory.get(cat);
        if (cards && cards.length > 0) {
            cards.sort((a, b) => {
                if (a.ActiveAccounts.length !== b.ActiveAccounts.length) {
                    return b.ActiveAccounts.length - a.ActiveAccounts.length;
                }
                if (a.Type.Available !== b.Type.Available) {
                    return a.Type.Available ? -1 : 1;
                }
                return a.Type.Name.localeCompare(b.Type.Name);
            });
            groups.push({ Category: cat, Cards: cards });
        }
    }
    return groups;
}

/** Input shape for {@link BuildConnectedAccountsAgentContext}. Never include tokens or secrets. */
export interface ConnectedAccountsAgentContextInput {
    SearchText: string;
    CategoryFilter: string;
    StatusFilter: ConnectedAccountStatusFilter;
    Types: readonly ConnectedAccountTypeCatalogItem[];
    ActiveAccounts: readonly MJUserConnectedAccountEntity[];
    EnabledBindingCount: number;
    VisibleTypeNames: readonly string[];
    SelectedAccountForBindingsLabel: string | null;
}

/**
 * Builds the read-only agent context payload for `ConnectedAccountsResource`.
 * Security invariant: publishes counts, category/status filters, and bounded display names only —
 * NEVER access tokens, API keys, refresh tokens, or secret field values.
 */
export function BuildConnectedAccountsAgentContext(
    input: ConnectedAccountsAgentContextInput
): Record<string, unknown> {
    const visibleTypes = BoundNameList(input.VisibleTypeNames);
    const connectedNames = BoundNameList(
        input.ActiveAccounts.map((a) => (a.Label ? `${a.Type || 'Account'} (${a.Label})` : a.Type || 'Account'))
    );
    return {
        Surface: 'my-connected-accounts',
        SearchText: input.SearchText,
        CategoryFilter: input.CategoryFilter,
        StatusFilter: input.StatusFilter,
        TotalTypeCount: input.Types.length,
        AvailableTypeCount: input.Types.filter((t) => t.Available).length,
        ConnectedAccountCount: input.ActiveAccounts.length,
        EnabledBindingCount: input.EnabledBindingCount,
        VisibleTypes: visibleTypes,
        VisibleTypesTruncated: input.VisibleTypeNames.length > visibleTypes.length,
        ConnectedAccounts: connectedNames,
        BindingsDrawerOpen: Boolean(input.SelectedAccountForBindingsLabel),
        SelectedAccountForBindings: input.SelectedAccountForBindingsLabel,
    };
}

/** Resolves whether a given connected account has an explicit binding for `(entityName, recordId)`. */
export function FindBindingForTarget(
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    accountId: string,
    targetEntityId: string | null,
    targetEntityName: string,
    targetRecordId: string
): MJUserConnectedAccountBindingEntity | null {
    return (
        bindings.find(
            (b) =>
                UUIDsEqual(b.UserConnectedAccountID, accountId) &&
                UUIDsEqual(b.TargetRecordID, targetRecordId) &&
                ((targetEntityId && UUIDsEqual(b.TargetEntityID, targetEntityId)) ||
                    (b.TargetEntity ?? '').trim().toLowerCase() === targetEntityName.toLowerCase())
        ) ?? null
    );
}

/** Lightweight projection of `MJ: AI Agents` loaded via `ResultType: 'simple'` for binding target pickers. */
export interface SimpleAgentBindingRow {
    ID: string;
    Name?: string | null;
    ParentID?: string | null;
    BaseAgentID?: string | null;
    OwnerUserID?: string | null;
    IconClass?: string | null;
}

/** Lightweight projection of `MJ: Applications` loaded via `ResultType: 'simple'` for binding target pickers. */
export interface SimpleApplicationBindingRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Icon?: string | null;
}

/** Projects lightweight agent and application rows into sorted `ConnectedAccountBindingTargetOption` lists. */
export function BuildBindingTargetOptions(params: {
    Agents: readonly SimpleAgentBindingRow[];
    Applications: readonly SimpleApplicationBindingRow[];
    AiAgentsEntityId: string | null;
    ApplicationsEntityId: string | null;
    CurrentUserId: string | null;
}): {
    AgentTargets: ConnectedAccountBindingTargetOption[];
    ApplicationTargets: ConnectedAccountBindingTargetOption[];
} {
    const { Agents, Applications, AiAgentsEntityId, ApplicationsEntityId, CurrentUserId } = params;
    const agentTargets: ConnectedAccountBindingTargetOption[] = AiAgentsEntityId
        ? Agents.filter((a) => a.ParentID == null || Boolean(a.BaseAgentID))
              .sort((a, b) => {
                  const aOwned = CurrentUserId && a.OwnerUserID && UUIDsEqual(a.OwnerUserID, CurrentUserId) ? 0 : 1;
                  const bOwned = CurrentUserId && b.OwnerUserID && UUIDsEqual(b.OwnerUserID, CurrentUserId) ? 0 : 1;
                  if (aOwned !== bOwned) {
                      return aOwned - bOwned;
                  }
                  return (a.Name ?? '').localeCompare(b.Name ?? '');
              })
              .map((a) => {
                  const isPersonal = Boolean(CurrentUserId && a.OwnerUserID && UUIDsEqual(a.OwnerUserID, CurrentUserId));
                  return {
                      EntityName: 'MJ: AI Agents' as const,
                      EntityID: AiAgentsEntityId,
                      RecordID: a.ID,
                      Name: a.Name?.trim() || 'Unnamed Agent',
                      Subtitle: isPersonal ? 'Personal agent' : 'Shared agent',
                      IconClass: a.IconClass || 'fa-solid fa-robot',
                  };
              })
        : [];

    const appTargets: ConnectedAccountBindingTargetOption[] = ApplicationsEntityId
        ? Applications.map((app) => ({
              EntityName: 'MJ: Applications' as const,
              EntityID: ApplicationsEntityId,
              RecordID: app.ID,
              Name: app.Name,
              Subtitle: app.Description?.slice(0, 80) || 'Explorer Application',
              IconClass: app.Icon || 'fa-solid fa-grid-2',
          }))
        : [];

    return { AgentTargets: agentTargets, ApplicationTargets: appTargets };
}

/** Raw server availability payload returned by `GET /oauth/connected-accounts/providers`. */
export interface RawConnectedAccountProviderAvailability {
    typeId?: string;
    name?: string;
    provider?: string;
    code?: string;
    slug?: string;
    category?: ConnectedAccountTypeCategory;
    description?: string | null;
    iconClass?: string | null;
    logoUrl?: string | null;
    authFlow?: ConnectedAccountAuthFlow;
    allowMultiplePerUser?: boolean;
    enabledForOrg?: boolean;
    configured?: boolean;
    available?: boolean;
    fieldSchema?: ConnectedAccountFieldSchema | null;
    availableScopes?: ConnectedAccountScopeOption[];
}

/** Merges `MJ: User Connected Account Types` entities with live server readiness metadata. */
export function MergeConnectedAccountTypeCatalog(
    entities: readonly MJUserConnectedAccountTypeEntity[],
    serverMap: UUIDMap<RawConnectedAccountProviderAvailability>
): ConnectedAccountTypeCatalogItem[] {
    return entities.map((e) => {
        const server = serverMap.Get(e.ID);
        const oauthCfg = e.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(e.OAuthConfigJSON) ?? null
            : null;
        const fieldSchema =
            server?.fieldSchema ??
            (e.FieldSchemaJSON ? SafeJSONParse<ConnectedAccountFieldSchema>(e.FieldSchemaJSON) ?? null : null);
        const availableScopes =
            server?.availableScopes ?? oauthCfg?.availableScopes ?? fieldSchema?.availableScopes ?? [];
        const enabledForOrg = server?.enabledForOrg ?? Boolean(e.IsEnabledForOrg);
        const configured =
            server?.configured ??
            (IsSecretAuthFlow(e.AuthFlow) ? Boolean(fieldSchema?.fields?.length) : false);
        return {
            TypeId: e.ID,
            Name: e.Name,
            Code: e.Code,
            Category: e.Category,
            Description: e.Description ?? null,
            IconClass: e.IconClass ?? null,
            LogoURL: e.LogoURL ?? null,
            AuthFlow: e.AuthFlow,
            AllowMultiplePerUser: Boolean(e.AllowMultiplePerUser),
            EnabledForOrg: enabledForOrg,
            Configured: configured,
            Available: server?.available ?? (enabledForOrg && configured),
            FieldSchema: fieldSchema,
            AvailableScopes: availableScopes,
            Status: e.Status,
        };
    });
}

/** Builds the filter-popover field schema for `ConnectedAccountsResourceComponent`. */
export function BuildConnectedAccountsFilterFields(
    types: readonly ConnectedAccountTypeCatalogItem[]
): FilterFieldConfig[] {
    const presentCategories = new Set(types.map((t) => t.Category));
    const categoryOptions: Array<{ text: string; value: string }> = [
        { text: 'All categories', value: 'all' },
        ...CONNECTED_ACCOUNT_CATEGORY_ORDER.filter((cat) => presentCategories.has(cat)).map((cat) => ({
            text: cat,
            value: cat,
        })),
    ];
    return [
        {
            key: 'category',
            type: 'dropdown',
            label: 'Category',
            icon: 'fa-solid fa-layer-group',
            options: categoryOptions,
        },
        {
            key: 'status',
            type: 'chips',
            label: 'Status',
            icon: 'fa-solid fa-plug',
            chipOptions: [
                { text: 'All', value: 'all' },
                { text: 'Connected', value: 'connected' },
                { text: 'Ready to Connect', value: 'available' },
            ],
        },
    ];
}

/** Initializes non-secret form values for a `FieldSchemaJSON` credential dialog (never pre-fills password fields). */
export function BuildInitialSecretFieldValues(
    type: ConnectedAccountTypeCatalogItem,
    existingAccount?: MJUserConnectedAccountEntity | null
): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of type.FieldSchema?.fields ?? []) {
        if (field.type === 'password') {
            values[field.name] = '';
        } else if (field.isExternalEmail && existingAccount?.ExternalEmail) {
            values[field.name] = existingAccount.ExternalEmail;
        } else if (field.isDisplayName && existingAccount?.DisplayName) {
            values[field.name] = existingAccount.DisplayName;
        } else if (field.isExternalAccountId && existingAccount?.ExternalAccountID) {
            values[field.name] = existingAccount.ExternalAccountID;
        } else {
            values[field.name] = '';
        }
    }
    return values;
}
