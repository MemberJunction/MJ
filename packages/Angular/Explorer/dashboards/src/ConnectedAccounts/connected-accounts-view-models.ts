import {
    ResolveLinkedInboxChannelsForAccountType,
    type InboxChannelTypeLite,
} from '@memberjunction/connected-accounts-core';
import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountTypeCategory,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, UUIDMap } from '@memberjunction/global';
import type { NavigationService } from '@memberjunction/ng-shared';
import type { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import {
    type AdminConnectorsStatusFilter,
    CONNECTED_ACCOUNT_CATEGORY_ORDER,
    type ConnectedAccountsTab,
    type ConnectedAccountStatusFilter,
    type ConnectedAccountTypeCatalogItem,
    FormatTokenExpiryRelative,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    type MyAccountsStatusFilter,
    SanitizeConnectedAccountIconClass,
    SanitizeConnectedAccountLogoUrl,
} from './connected-accounts-helpers';
import {
    type AccountWorkSurfaceControlItem,
    BuildAccountWorkSurfaceItems,
} from './connected-accounts-work-surfaces.helpers';

/** Card view-model pairing one account type with the signed-in user's connected instances & binding count. */
export interface ConnectedAccountCardViewModel {
    Type: ConnectedAccountTypeCatalogItem;
    Accounts: MJUserConnectedAccountEntity[];
    ActiveAccounts: MJUserConnectedAccountEntity[];
    TotalBindingCount: number;
}

/** Category group rendered in the legacy unified Connected Accounts card grid. */
export interface ConnectedAccountCategoryGroup {
    Category: ConnectedAccountTypeCategory;
    Cards: ConnectedAccountCardViewModel[];
}

/** Card view-model for a single personal connected account shown on the `My Accounts` tab. */
export interface MyConnectedAccountItem {
    Account: MJUserConnectedAccountEntity;
    Type: ConnectedAccountTypeCatalogItem | null;
    TypeName: string;
    AuthFlow: ConnectedAccountAuthFlow | null;
    IconClass: string;
    LogoURL: string | null;
    Label: string | null;
    IdentityText: string;
    Status: MJUserConnectedAccountEntity['Status'];
    StatusTone: 'success' | 'warn' | 'error';
    ExpiryRelative: string | null;
    IsActive: boolean;
    NeedsAttention: boolean;
    IsOrgDisabled: boolean;
    IsPolicyBlocked: boolean;
    BindingCount: number;
    BindingsSummaryLabel: string;
    CanReconnect: boolean;
    CanDisconnect: boolean;
    WorkSurfaces: AccountWorkSurfaceControlItem[];
    EnabledWorkSurfaceCount: number;
}

/** Result of filtering & projecting the signed-in user's personal connected accounts. */
export interface MyConnectedAccountsResult {
    Items: MyConnectedAccountItem[];
    AllCount: number;
    ActiveCount: number;
    AttentionCount: number;
}

/** Card view-model for one connector type on the Owner-only `Organization Connectors` tab. */
export interface AdminConnectorCardViewModel {
    Type: ConnectedAccountTypeCatalogItem;
    ReadinessStatus: 'ready' | 'needs-setup' | 'disabled';
    StatusLabel: 'Ready' | 'Missing OAuth Credentials' | 'Blocked by Org Policy' | 'Disabled for Org';
    PersonalConnectionCount: number;
    ActivePersonalConnectionCount: number;
    InboxChannels: InboxChannelTypeLite[];
}

/** Category group rendered in the Owner-only `Organization Connectors` tab. */
export interface AdminConnectorCategoryGroup {
    Category: ConnectedAccountTypeCategory;
    Cards: AdminConnectorCardViewModel[];
}

/** Option rendered in Step 1 of the `+ Connect Account` guided wizard (org-enabled & available only). */
export interface ConnectWizardTypeOption {
    Type: ConnectedAccountTypeCatalogItem;
    ExistingActiveAccount: MJUserConnectedAccountEntity | null;
    ExistingInactiveAccount: MJUserConnectedAccountEntity | null;
    AlreadyConnectedSingleAccount: boolean;
}

/** Filtered Step 1 wizard catalog along with count of types hidden because disabled or unconfigured. */
export interface ConnectWizardCatalogResult {
    Options: ConnectWizardTypeOption[];
    HiddenTypesCount: number;
}

function accountStatusTone(status: MJUserConnectedAccountEntity['Status']): 'success' | 'warn' | 'error' {
    switch (status) {
        case 'Connected':
            return 'success';
        case 'Revoked':
        case 'Error':
            return 'error';
        case 'Expired':
        case 'Disconnected':
        default:
            return 'warn';
    }
}

function canReconnectAccountType(type: ConnectedAccountTypeCatalogItem | null): boolean {
    if (!type || type.Status !== 'Active' || !type.EnabledForOrg) {
        return false;
    }
    if (!IsOAuthAuthFlow(type.AuthFlow) && !IsSecretAuthFlow(type.AuthFlow)) {
        return false;
    }
    return type.Available || type.ServerAvailabilityKnown === false;
}

/** Projects the signed-in user's personal connected accounts (both active and inactive/attention) for Tab 1. */
export function BuildMyConnectedAccountItems(
    accounts: readonly MJUserConnectedAccountEntity[],
    types: readonly ConnectedAccountTypeCatalogItem[],
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    options?: {
        SearchText?: string;
        StatusFilter?: MyAccountsStatusFilter;
        NowMs?: number;
        WorkSurfaceTypes?: readonly MJWorkSurfaceTypeEntity[];
        WorkSurfacePreferences?: readonly MJUserWorkSurfacePreferenceEntity[];
    }
): MyConnectedAccountsResult {
    const typesById = new UUIDMap<ConnectedAccountTypeCatalogItem>();
    const typesByNameOrCode = new Map<string, ConnectedAccountTypeCatalogItem>();
    for (const type of types) {
        typesById.Set(type.TypeId, type);
        const normName = type.Name.trim().toLowerCase();
        const normCode = type.Code.trim().toLowerCase();
        if (normName && !typesByNameOrCode.has(normName)) {
            typesByNameOrCode.set(normName, type);
        }
        if (normCode && !typesByNameOrCode.has(normCode)) {
            typesByNameOrCode.set(normCode, type);
        }
    }

    const enabledBindingsByAccount = new UUIDMap<number>();
    for (const binding of bindings) {
        if (binding.IsEnabled) {
            enabledBindingsByAccount.Set(
                binding.UserConnectedAccountID,
                (enabledBindingsByAccount.Get(binding.UserConnectedAccountID) ?? 0) + 1
            );
        }
    }

    const surfaceTypes = options?.WorkSurfaceTypes ?? [];
    const surfacePreferences = options?.WorkSurfacePreferences ?? [];
    const nowMs = options?.NowMs ?? Date.now();
    const allItems: MyConnectedAccountItem[] = accounts.map((acct) => {
        const type =
            (acct.TypeID ? typesById.Get(acct.TypeID) : undefined) ??
            (acct.Type ? typesByNameOrCode.get(acct.Type.trim().toLowerCase()) : undefined) ??
            null;
        const typeName = type?.Name ?? acct.Type?.trim() ?? 'Connected Account';
        const bindingCount = enabledBindingsByAccount.Get(acct.ID) ?? 0;
        const identityText =
            acct.ExternalEmail?.trim() ||
            acct.DisplayName?.trim() ||
            acct.ExternalAccountID?.trim() ||
            'Personal account';
        const isConnectedStatus = acct.Status === 'Connected';
        const isOrgDisabled = Boolean(type && !type.EnabledForOrg);
        const isPolicyBlocked = Boolean(type && type.EnabledForOrg && type.PolicyAllowed === false);
        const isBlockedByOrg = isOrgDisabled || isPolicyBlocked;
        const isActive = isConnectedStatus && !isBlockedByOrg;
        const statusTone = isConnectedStatus ? (isBlockedByOrg ? 'warn' : 'success') : accountStatusTone(acct.Status);
        const workSurfaces = BuildAccountWorkSurfaceItems(
            acct,
            type,
            surfaceTypes,
            surfacePreferences,
            accounts
        );
        const enabledWorkSurfaceCount = workSurfaces.filter((s) => s.IsEnabled).length;
        return {
            Account: acct,
            Type: type,
            TypeName: typeName,
            AuthFlow: type?.AuthFlow ?? null,
            IconClass: SanitizeConnectedAccountIconClass(type?.IconClass),
            LogoURL: SanitizeConnectedAccountLogoUrl(type?.LogoURL),
            Label: acct.Label?.trim() || null,
            IdentityText: identityText,
            Status: acct.Status,
            StatusTone: statusTone,
            ExpiryRelative: isConnectedStatus ? FormatTokenExpiryRelative(acct.ExpiresAt, nowMs) : null,
            IsActive: isActive,
            NeedsAttention: !isActive,
            IsOrgDisabled: isOrgDisabled,
            IsPolicyBlocked: isPolicyBlocked,
            BindingCount: bindingCount,
            BindingsSummaryLabel: bindingCount === 0 ? 'No agent bindings' : `${bindingCount} bound`,
            CanReconnect: canReconnectAccountType(type),
            CanDisconnect: isConnectedStatus,
            WorkSurfaces: workSurfaces,
            EnabledWorkSurfaceCount: enabledWorkSurfaceCount,
        };
    });

    allItems.sort((a, b) => {
        if (a.IsActive !== b.IsActive) {
            return a.IsActive ? -1 : 1;
        }
        const typeCmp = a.TypeName.localeCompare(b.TypeName);
        if (typeCmp !== 0) {
            return typeCmp;
        }
        return (a.Label ?? a.IdentityText).localeCompare(b.Label ?? b.IdentityText);
    });

    const activeCount = allItems.filter((item) => item.IsActive).length;
    const attentionCount = allItems.length - activeCount;
    const statusFilter = options?.StatusFilter ?? 'all';
    const query = (options?.SearchText ?? '').trim().toLowerCase();

    const filtered = allItems.filter((item) => {
        if (statusFilter === 'active' && !item.IsActive) {
            return false;
        }
        if (statusFilter === 'attention' && !item.NeedsAttention) {
            return false;
        }
        if (query) {
            const haystack = [
                item.TypeName,
                item.Type?.Code ?? '',
                item.Type?.Category ?? '',
                item.AuthFlow ?? '',
                item.Label ?? '',
                item.Account.ExternalEmail ?? '',
                item.Account.DisplayName ?? '',
                item.IdentityText,
                item.Status,
                item.IsOrgDisabled ? 'disabled for org' : '',
                item.IsPolicyBlocked ? 'blocked by org policy' : '',
                ...item.WorkSurfaces.map((s) => `${s.Name} ${s.Category}`),
            ]
                .join(' ')
                .toLowerCase();
            if (!haystack.includes(query)) {
                return false;
            }
        }
        return true;
    });

    return {
        Items: filtered,
        AllCount: allItems.length,
        ActiveCount: activeCount,
        AttentionCount: attentionCount,
    };
}

/** Groups organization connector types by category for the Owner-only `Organization Connectors` tab. */
export function GroupAdminAccountTypeCards(
    types: readonly ConnectedAccountTypeCatalogItem[],
    accounts: readonly MJUserConnectedAccountEntity[],
    options: {
        SearchText: string;
        CategoryFilter: string;
        StatusFilter: AdminConnectorsStatusFilter;
        InboxChannelTypes?: readonly InboxChannelTypeLite[];
    }
): AdminConnectorCategoryGroup[] {
    const accountsByType = GroupByUUID(accounts, (a) => a.TypeID);
    const query = options.SearchText.trim().toLowerCase();
    const categoryFilter = options.CategoryFilter.trim().toLowerCase();
    const cardsByCategory = new Map<ConnectedAccountTypeCategory, AdminConnectorCardViewModel[]>();

    for (const type of types) {
        if (type.Status !== 'Active') {
            continue;
        }
        const isPolicyBlocked = type.PolicyAllowed === false;
        const readinessStatus: AdminConnectorCardViewModel['ReadinessStatus'] = !type.EnabledForOrg
            ? 'disabled'
            : isPolicyBlocked || !type.Configured
              ? 'needs-setup'
              : 'ready';
        if (categoryFilter && categoryFilter !== 'all' && type.Category.toLowerCase() !== categoryFilter) {
            continue;
        }
        if (options.StatusFilter !== 'all' && readinessStatus !== options.StatusFilter) {
            continue;
        }
        if (query) {
            const haystack = [
                type.Name,
                type.Code,
                type.Category,
                type.AuthFlow,
                type.Description ?? '',
                type.SetupHint?.EnvPrefix ?? '',
            ]
                .join(' ')
                .toLowerCase();
            if (!haystack.includes(query)) {
                continue;
            }
        }

        const personalAccounts = accountsByType.Get(type.TypeId) ?? [];
        const activePersonalCount = personalAccounts.filter((a) => a.Status === 'Connected').length;
        const statusLabel: AdminConnectorCardViewModel['StatusLabel'] =
            readinessStatus === 'ready'
                ? 'Ready'
                : readinessStatus === 'disabled'
                  ? 'Disabled for Org'
                  : isPolicyBlocked
                    ? 'Blocked by Org Policy'
                    : 'Missing OAuth Credentials';

        const linkedInboxChannels = options.InboxChannelTypes
            ? ResolveLinkedInboxChannelsForAccountType({
                  AccountTypeId: type.TypeId,
                  AccountTypeCode: type.Code,
                  ChannelTypes: options.InboxChannelTypes,
                  OptInOnly: true,
              })
            : [];
        const bucket = cardsByCategory.get(type.Category) ?? [];
        bucket.push({
            Type: type,
            ReadinessStatus: readinessStatus,
            StatusLabel: statusLabel,
            PersonalConnectionCount: personalAccounts.length,
            ActivePersonalConnectionCount: activePersonalCount,
            InboxChannels: linkedInboxChannels,
        });
        cardsByCategory.set(type.Category, bucket);
    }

    const groups: AdminConnectorCategoryGroup[] = [];
    for (const cat of CONNECTED_ACCOUNT_CATEGORY_ORDER) {
        const cards = cardsByCategory.get(cat);
        if (cards && cards.length > 0) {
            cards.sort((a, b) => a.Type.Name.localeCompare(b.Type.Name));
            groups.push({ Category: cat, Cards: cards });
        }
    }
    return groups;
}

/**
 * Builds the selectable connector list for Step 1 of `+ Connect Account`.
 * Excludes disabled or unconfigured types so non-admin users only see connectors they can actually use.
 */
export function FilterConnectWizardTypes(
    types: readonly ConnectedAccountTypeCatalogItem[],
    accounts: readonly MJUserConnectedAccountEntity[],
    searchText: string
): ConnectWizardCatalogResult {
    const accountsByType = GroupByUUID(accounts, (a) => a.TypeID);
    const query = searchText.trim().toLowerCase();
    let hiddenCount = 0;
    const options: ConnectWizardTypeOption[] = [];

    for (const type of types) {
        if (type.Status !== 'Active') {
            continue;
        }
        if (!type.EnabledForOrg || !type.Available) {
            hiddenCount++;
            continue;
        }
        if (query) {
            const haystack = [type.Name, type.Code, type.Category, type.AuthFlow, type.Description ?? '']
                .join(' ')
                .toLowerCase();
            if (!haystack.includes(query)) {
                continue;
            }
        }
        const typeAccounts = accountsByType.Get(type.TypeId) ?? [];
        const existingActive = typeAccounts.find((a) => a.Status === 'Connected') ?? null;
        const existingInactive = typeAccounts.find((a) => a.Status !== 'Connected') ?? null;
        options.push({
            Type: type,
            ExistingActiveAccount: existingActive,
            ExistingInactiveAccount: existingInactive,
            AlreadyConnectedSingleAccount: !type.AllowMultiplePerUser && Boolean(existingActive),
        });
    }

    options.sort((a, b) => {
        if (a.AlreadyConnectedSingleAccount !== b.AlreadyConnectedSingleAccount) {
            return a.AlreadyConnectedSingleAccount ? 1 : -1;
        }
        return a.Type.Name.localeCompare(b.Type.Name);
    });

    return { Options: options, HiddenTypesCount: hiddenCount };
}

/** Builds the filter-popover field schema for the Owner-only `Organization Connectors` tab. */
export function BuildAdminConnectorsFilterFields(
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
            label: 'Readiness',
            icon: 'fa-solid fa-shield-halved',
            chipOptions: [
                { text: 'All', value: 'all' },
                { text: 'Ready', value: 'ready' },
                { text: 'Needs Setup', value: 'needs-setup' },
                { text: 'Disabled for Org', value: 'disabled' },
            ],
        },
    ];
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
    const accountsByType = GroupByUUID(accounts, (a) => a.TypeID);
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

/** Builds the filter-popover field schema for `GroupConnectedAccountCards` callers. */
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

/** Normalized route query state for `ConnectedAccountsResourceComponent`. */
export interface ConnectedAccountsQueryState {
    ActiveTab: ConnectedAccountsTab;
    SearchText: string;
    MyStatusFilter: MyAccountsStatusFilter;
    AdminCategoryFilter: string;
    AdminStatusFilter: AdminConnectorsStatusFilter;
}

/** Parses URL query parameters with fail-closed non-Owner clamping (`admin` -> `accounts`). */
export function ParseConnectedAccountsQueryState(
    qp: Record<string, string>,
    isOwnerAdmin: boolean
): ConnectedAccountsQueryState {
    const activeTab: ConnectedAccountsTab = qp['tab'] === 'admin' && isOwnerAdmin ? 'admin' : 'accounts';
    const searchText = qp['search'] ?? '';
    const adminCategoryFilter = qp['category'] ?? 'all';
    const rawStatus = qp['status'];
    if (activeTab === 'admin') {
        const adminStatus: AdminConnectorsStatusFilter =
            rawStatus === 'ready' || rawStatus === 'needs-setup' || rawStatus === 'disabled' ? rawStatus : 'all';
        return {
            ActiveTab: activeTab,
            SearchText: searchText,
            MyStatusFilter: 'all',
            AdminCategoryFilter: adminCategoryFilter,
            AdminStatusFilter: adminStatus,
        };
    }
    const myStatus: MyAccountsStatusFilter =
        rawStatus === 'active' || rawStatus === 'connected'
            ? 'active'
            : rawStatus === 'attention'
              ? 'attention'
              : 'all';
    return {
        ActiveTab: activeTab,
        SearchText: searchText,
        MyStatusFilter: myStatus,
        AdminCategoryFilter: adminCategoryFilter,
        AdminStatusFilter: 'all',
    };
}

/** Serializes current tab/search/filter state to nullable query parameter entries. */
export function BuildConnectedAccountsQueryParams(
    state: ConnectedAccountsQueryState,
    isOwnerAdmin: boolean
): Record<string, string | null> {
    const isAdminTab = isOwnerAdmin && state.ActiveTab === 'admin';
    const activeStatus = isAdminTab ? state.AdminStatusFilter : state.MyStatusFilter;
    return {
        tab: isAdminTab ? 'admin' : null,
        search: state.SearchText.trim() || null,
        category: isAdminTab && state.AdminCategoryFilter !== 'all' ? state.AdminCategoryFilter : null,
        status: activeStatus !== 'all' ? activeStatus : null,
    };
}

/** Callbacks wired into {@link BuildConnectedAccountsClientTools} by `ConnectedAccountsResourceComponent`. */
export interface ConnectedAccountsClientToolHooks {
    CanManageOrgConnectors: () => boolean;
    GetActiveTab: () => ConnectedAccountsTab;
    GetStats: () => {
        ConnectedAccountCount: number;
        AttentionAccountCount: number;
        EnabledBindingCount: number;
        VisibleItemCount: number;
        SearchText: string;
        AdminCategoryFilter: string;
        VisibleCategoryCount: number;
    };
    Refresh: () => Promise<void>;
    SwitchTab: (tab: ConnectedAccountsTab) => void;
    Search: (query: string) => void;
    FilterAdminCategory: (category: string) => void;
}

/** Builds the read-only navigation/filter/refresh client tools registered with NavigationService. */
export function BuildConnectedAccountsClientTools(
    hooks: ConnectedAccountsClientToolHooks
): Parameters<NavigationService['SetAgentClientTools']>[1] {
    return [
        {
            Name: 'RefreshConnectedAccounts',
            Description: 'Reload available connected account types, your connected accounts, and bindings.',
            ParameterSchema: { type: 'object', properties: {} },
            Handler: async () => {
                await hooks.Refresh();
                const stats = hooks.GetStats();
                return {
                    Success: true,
                    Data: {
                        ConnectedAccountCount: stats.ConnectedAccountCount,
                        AttentionAccountCount: stats.AttentionAccountCount,
                        EnabledBindingCount: stats.EnabledBindingCount,
                    },
                };
            },
        },
        {
            Name: 'SwitchConnectedAccountsTab',
            Description: 'Switch between "accounts" (My Accounts) and "admin" (Organization Connectors, authorized admins only).',
            ParameterSchema: {
                type: 'object',
                properties: {
                    tab: { type: 'string', enum: ['accounts', 'admin'], description: 'Target tab key.' },
                },
                required: ['tab'],
            },
            Handler: async (params) => {
                const requested: ConnectedAccountsTab = params['tab'] === 'admin' ? 'admin' : 'accounts';
                if (requested === 'admin' && !hooks.CanManageOrgConnectors()) {
                    return {
                        Success: false,
                        Error: 'Organization Connectors tab requires Owner privileges or the "Connected Accounts: Manage Organization Connectors" authorization.',
                    };
                }
                hooks.SwitchTab(requested);
                return { Success: true, Data: { ActiveTab: hooks.GetActiveTab() } };
            },
        },
        {
            Name: 'SearchConnectedAccounts',
            Description: 'Filter the visible Connected Accounts view by search text (empty string clears).',
            ParameterSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Search text to filter accounts or connectors.' },
                },
                required: ['query'],
            },
            Handler: async (params) => {
                const query = typeof params['query'] === 'string' ? params['query'] : '';
                hooks.Search(query);
                const stats = hooks.GetStats();
                return {
                    Success: true,
                    Data: {
                        SearchText: stats.SearchText,
                        VisibleItemCount: stats.VisibleItemCount,
                    },
                };
            },
        },
        {
            Name: 'FilterConnectedAccountsByCategory',
            Description: 'Filter Organization Connectors (admin tab) by category name (or "all").',
            ParameterSchema: {
                type: 'object',
                properties: {
                    category: { type: 'string', description: 'Category name or "all".' },
                },
                required: ['category'],
            },
            Handler: async (params) => {
                if (!hooks.CanManageOrgConnectors()) {
                    return {
                        Success: false,
                        Error: 'Category filtering on Organization Connectors requires Owner privileges or the "Connected Accounts: Manage Organization Connectors" authorization.',
                    };
                }
                const cat =
                    typeof params['category'] === 'string' && params['category'].trim()
                        ? params['category'].trim()
                        : 'all';
                hooks.FilterAdminCategory(cat);
                const stats = hooks.GetStats();
                return {
                    Success: true,
                    Data: {
                        CategoryFilter: stats.AdminCategoryFilter,
                        VisibleCategoryCount: stats.VisibleCategoryCount,
                    },
                };
            },
        },
    ];
}
