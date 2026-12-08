import {
    type ConnectedAccountScopeOption,
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
    type WorkSurfaceCategory,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    type ConnectedAccountTypeCatalogItem,
    ParseOAuthScopeTokens,
    SanitizeConnectedAccountIconClass,
} from './connected-accounts-helpers';

/** Maximum decimal places supported by the SQL `decimal(10, 4)` column `DailyCostCapUSD`. */
const DAILY_CAP_DECIMAL_SCALE = 10_000;

/** Canonical display sort order for `WorkSurfaceType.Category` inside a Connected Account card. */
const WORK_SURFACE_CATEGORY_ORDER: Readonly<Record<WorkSurfaceCategory, number>> = {
    Mail: 0,
    Calendar: 1,
    Chat: 2,
    Space: 3,
};

/** Fallback Font Awesome icon classes derived from `WorkSurfaceType.Category`. */
const WORK_SURFACE_CATEGORY_FALLBACK_ICONS: Readonly<Record<WorkSurfaceCategory, string>> = {
    Mail: 'fa-solid fa-envelope',
    Calendar: 'fa-solid fa-calendar-days',
    Chat: 'fa-solid fa-comments',
    Space: 'fa-solid fa-layer-group',
};

/** Fallback Font Awesome icon when both `IconClass` and `Category` fail to match a known class. */
const DEFAULT_WORK_SURFACE_ICON_CLASS = 'fa-solid fa-bolt';

interface DirectMessageScopeRule {
    /** Normalized lowercase keys (provider name or surface code) that this scope rule applies to. */
    readonly MatchKeys: readonly string[];
    /** Lowercase scope tokens or URL suffixes any one of which satisfies DM read permission. */
    readonly SatisfiedByTokens: readonly string[];
    /** Human-readable scope names recommended to the user when missing. */
    readonly RecommendedScopes: readonly string[];
}

/**
 * Metadata-assisted scope rules used to warn users when their OAuth `GrantedScopes`
 * do not yet include a direct-message read scope for a chat work surface.
 */
const DIRECT_MESSAGE_SCOPE_RULES: readonly DirectMessageScopeRule[] = [
    {
        MatchKeys: ['microsoft 365', 'microsoft365', 'teamschat'],
        SatisfiedByTokens: ['chat.read', 'chat.readwrite', 'chat.read.all', 'chat.readwrite.all'],
        RecommendedScopes: ['Chat.Read'],
    },
    {
        MatchKeys: ['slack'],
        SatisfiedByTokens: ['im:history', 'mpim:history'],
        RecommendedScopes: ['im:history', 'mpim:history'],
    },
    {
        MatchKeys: ['google', 'googlechat'],
        SatisfiedByTokens: ['chat.messages.readonly', 'chat.messages'],
        RecommendedScopes: ['chat.messages.readonly'],
    },
];

/** View-model for a single child Work Surface rendered inside an active Connected Account card. */
export interface AccountWorkSurfaceControlItem {
    SurfaceType: MJWorkSurfaceTypeEntity;
    Preference: MJUserWorkSurfacePreferenceEntity | null;
    SurfaceTypeId: string;
    Code: string;
    Name: string;
    Category: MJWorkSurfaceTypeEntity['Category'];
    IconClass: string;
    Description: string | null;
    SupportsDirectMessages: boolean;
    SupportsChannelSelection: boolean;
    IsEnabled: boolean;
    /** True when the user's preference row for this surface is currently enabled on a different connected account. */
    IsActiveOnOtherAccount: boolean;
    IncludeDirectMessages: boolean;
    DailyCostCapUSD: number;
    DefaultDailyCostCapUSD: number;
    DailySpendUSD: number;
    ExclusionsCount: number;
    SelectedChannelsCount: number;
    AdminOptedInByName: string | null;
    AdminOptedInAt: Date | null;
    UserOptedOutAt: Date | null;
    LastSyncedAt: Date | null;
    LastError: string | null;
    MissingDirectMessageScopes: readonly string[];
    NeedsDirectMessageScopeUpdate: boolean;
}

/** Validation outcome for a user-entered `DailyCostCapUSD` value. */
export interface DailyCostCapValidationResult {
    Valid: boolean;
    Value?: number;
    ErrorMessage?: string;
}

/** Normalizes a provider or code string for case-insensitive trimmed equality comparisons. */
function normalizeProviderKey(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase();
}

/** Strips non-alphanumeric characters for resilient fallback comparison between provider names and codes. */
function normalizeAlphanumericSlug(value: string | null | undefined): string {
    return normalizeProviderKey(value).replace(/[^a-z0-9]/g, '');
}

/** Resolves a sanitized Font Awesome icon class for a work surface type, falling back by category. */
export function ResolveWorkSurfaceIconClass(
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'IconClass' | 'Category'>
): string {
    const categoryFallback =
        WORK_SURFACE_CATEGORY_FALLBACK_ICONS[surfaceType.Category] ?? DEFAULT_WORK_SURFACE_ICON_CLASS;
    return SanitizeConnectedAccountIconClass(surfaceType.IconClass, categoryFallback);
}

/**
 * Returns `true` when an org-enabled, active `MJ: Work Surface Types` record maps dynamically
 * to the given Connected Account via `WorkSurfaceType.ConnectedAccountProvider`.
 */
export function DoesWorkSurfaceMatchAccount(
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'ConnectedAccountProvider' | 'IsActive' | 'IsEnabledForOrg'>,
    account: Pick<MJUserConnectedAccountEntity, 'Type'>,
    accountType?: Pick<ConnectedAccountTypeCatalogItem, 'Name' | 'Code'> | null
): boolean {
    if (!surfaceType.IsActive || !surfaceType.IsEnabledForOrg) {
        return false;
    }
    const surfaceProvider = normalizeProviderKey(surfaceType.ConnectedAccountProvider);
    if (!surfaceProvider) {
        return false;
    }
    const accountProvider = normalizeProviderKey(account.Type);
    const catalogName = normalizeProviderKey(accountType?.Name);
    if (accountProvider && accountProvider === surfaceProvider) {
        return true;
    }
    if (catalogName && catalogName === surfaceProvider) {
        return true;
    }
    if (!accountProvider && accountType?.Code) {
        return normalizeAlphanumericSlug(surfaceProvider) === normalizeAlphanumericSlug(accountType.Code);
    }
    return false;
}

/** Returns `true` when a granted OAuth scope token satisfies a target lowercase token or URL suffix. */
function doesGrantedScopeSatisfy(grantedLower: string, targetLower: string): boolean {
    return grantedLower === targetLower || grantedLower.endsWith(`/${targetLower}`);
}

/** Finds any matching DM scope rule for `surfaceType` by code or connected account provider. */
function findDirectMessageScopeRule(
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'Code' | 'ConnectedAccountProvider'>
): DirectMessageScopeRule | null {
    const codeKey = normalizeProviderKey(surfaceType.Code);
    const providerKey = normalizeProviderKey(surfaceType.ConnectedAccountProvider);
    for (const rule of DIRECT_MESSAGE_SCOPE_RULES) {
        if (
            (codeKey && rule.MatchKeys.includes(codeKey)) ||
            (providerKey && rule.MatchKeys.includes(providerKey))
        ) {
            return rule;
        }
    }
    return null;
}

/**
 * Fallback DM scope discovery for future chat providers whose OAuth catalog defines
 * `availableScopes` mentioning direct messages.
 */
function findCatalogDirectMessageScopes(
    availableScopes: readonly ConnectedAccountScopeOption[] | undefined
): string[] {
    if (!availableScopes || availableScopes.length === 0) {
        return [];
    }
    return availableScopes
        .filter((opt) => {
            const text = `${opt.scope} ${opt.label} ${opt.description ?? ''}`.toLowerCase();
            return text.includes('direct message') || text.includes('dm') || text.includes('im:history');
        })
        .map((opt) => opt.scope.trim())
        .filter(Boolean);
}

/**
 * Inspects `grantedScopes` for a work surface with `SupportsDirectMessages === true` and returns
 * any missing DM scope names that require OAuth reconnect/consent.
 *
 * Returns `[]` when the surface does not support DMs, when `grantedScopes` is empty/untracked,
 * or when at least one recognized DM read scope is already granted.
 */
export function DetectMissingDirectMessageScopes(
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'SupportsDirectMessages' | 'Code' | 'ConnectedAccountProvider'>,
    grantedScopes: string | null | undefined,
    availableScopes?: readonly ConnectedAccountScopeOption[]
): string[] {
    if (!surfaceType.SupportsDirectMessages) {
        return [];
    }
    const grantedLower = ParseOAuthScopeTokens(grantedScopes).map((token) => token.toLowerCase());
    if (grantedLower.length === 0) {
        return [];
    }

    const rule = findDirectMessageScopeRule(surfaceType);
    if (rule) {
        const hasAny = rule.SatisfiedByTokens.some((target) =>
            grantedLower.some((granted) => doesGrantedScopeSatisfy(granted, target))
        );
        return hasAny ? [] : [...rule.RecommendedScopes];
    }

    const catalogDmScopes = findCatalogDirectMessageScopes(availableScopes);
    if (catalogDmScopes.length === 0) {
        return [];
    }
    const hasCatalogScope = catalogDmScopes.some((scope) => {
        const target = scope.toLowerCase();
        return grantedLower.some((granted) => doesGrantedScopeSatisfy(granted, target));
    });
    return hasCatalogScope ? [] : catalogDmScopes;
}

/** Counts total configured exclusion entries across all list keys in `ExclusionsJSON`. */
export function CountWorkSurfaceExclusions(exclusionsJson: string | null | undefined): number {
    if (!exclusionsJson || !exclusionsJson.trim()) {
        return 0;
    }
    const parsed = SafeJSONParse<WorkSurfaceExclusionRules>(exclusionsJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 0;
    }
    return (
        (Array.isArray(parsed.senders) ? parsed.senders.length : 0) +
        (Array.isArray(parsed.domains) ? parsed.domains.length : 0) +
        (Array.isArray(parsed.channels) ? parsed.channels.length : 0) +
        (Array.isArray(parsed.folders) ? parsed.folders.length : 0) +
        (Array.isArray(parsed.labels) ? parsed.labels.length : 0) +
        (Array.isArray(parsed.sensitivityLabels) ? parsed.sensitivityLabels.length : 0)
    );
}

/** Counts valid selected channel entries in `SelectedChannelsJSON`. */
export function CountWorkSurfaceSelectedChannels(selectedChannelsJson: string | null | undefined): number {
    if (!selectedChannelsJson || !selectedChannelsJson.trim()) {
        return 0;
    }
    const parsed = SafeJSONParse<WorkSurfaceSelectedChannel[]>(selectedChannelsJson);
    if (!Array.isArray(parsed)) {
        return 0;
    }
    return parsed.filter(
        (entry) => Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim())
    ).length;
}

/** Formats a USD daily cost cap cleanly (e.g. `$1.00`, `$0.50`). */
export function FormatWorkSurfaceCurrency(amountUsd: number): string {
    const safe = Number.isFinite(amountUsd) && amountUsd >= 0 ? amountUsd : 0;
    return `$${safe.toFixed(2)}`;
}

/** Formats a compact human-readable provenance date (e.g. `Dec 8, 2026`), or `null` when absent/invalid. */
export function FormatWorkSurfaceProvenanceDate(value: Date | string | null | undefined): string | null {
    if (!value) {
        return null;
    }
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) {
        return null;
    }
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Validates a user-entered `DailyCostCapUSD` value against finite non-negative bounds and
 * the server-enforced org daily ceiling (`MJWorkSurfaceTypeEntity.DefaultDailyCostCapUSD`) for non-admins.
 */
export function ValidateDailyCostCapInput(
    rawValue: string | number,
    options?: {
        MaxCapUSD?: number | null;
        PreviousCapUSD?: number | null;
        IsOrgAdmin?: boolean;
    }
): DailyCostCapValidationResult {
    const trimmed = typeof rawValue === 'number' ? String(rawValue) : rawValue.trim();
    if (!trimmed) {
        return { Valid: false, ErrorMessage: 'Enter a daily cost cap (for example, 1.00).' };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return { Valid: false, ErrorMessage: 'Daily cost cap must be a non-negative number.' };
    }
    const normalized = Math.round(parsed * DAILY_CAP_DECIMAL_SCALE) / DAILY_CAP_DECIMAL_SCALE;
    const maxCap = options?.MaxCapUSD;
    const isRaisingCap =
        options?.PreviousCapUSD === undefined ||
        options.PreviousCapUSD === null ||
        normalized > options.PreviousCapUSD;
    if (
        !options?.IsOrgAdmin &&
        isRaisingCap &&
        maxCap !== undefined &&
        maxCap !== null &&
        Number.isFinite(maxCap) &&
        normalized > maxCap
    ) {
        return {
            Valid: false,
            ErrorMessage: `Daily cap (${FormatWorkSurfaceCurrency(normalized)}) cannot exceed the organization ceiling (${FormatWorkSurfaceCurrency(maxCap)}).`,
        };
    }
    return { Valid: true, Value: normalized };
}

/** Builds a stable composite busy key for a `(connectedAccountId, workSurfaceTypeId)` action. */
export function BuildWorkSurfaceBusyKey(accountId: string, surfaceTypeId: string): string {
    return `ws:${NormalizeUUID(accountId)}:${NormalizeUUID(surfaceTypeId)}`;
}

/** Projects a single matched `WorkSurfaceType` and optional preference row into a control view-model. */
function projectSingleWorkSurfaceItem(
    surfaceType: MJWorkSurfaceTypeEntity,
    pref: MJUserWorkSurfacePreferenceEntity | null,
    account: MJUserConnectedAccountEntity,
    accountType: ConnectedAccountTypeCatalogItem | null
): AccountWorkSurfaceControlItem {
    const prefBoundToOther = Boolean(
        pref?.IsEnabled &&
            pref.UserConnectedAccountID &&
            !UUIDsEqual(pref.UserConnectedAccountID, account.ID)
    );
    const isEnabled = Boolean(pref?.IsEnabled) && !prefBoundToOther;
    const includeDirectMessages = isEnabled && Boolean(pref?.IncludeDirectMessages);
    const defaultCap = Number(surfaceType.DefaultDailyCostCapUSD ?? DEFAULT_SURFACE_DAILY_COST_CAP_USD);
    const dailyCap = pref ? Number(pref.DailyCostCapUSD ?? defaultCap) : defaultCap;
    const missingDmScopes = DetectMissingDirectMessageScopes(
        surfaceType,
        account.GrantedScopes,
        accountType?.AvailableScopes
    );

    return {
        SurfaceType: surfaceType,
        Preference: pref,
        SurfaceTypeId: surfaceType.ID,
        Code: surfaceType.Code,
        Name: surfaceType.Name,
        Category: surfaceType.Category,
        IconClass: ResolveWorkSurfaceIconClass(surfaceType),
        Description: surfaceType.Description ?? null,
        SupportsDirectMessages: Boolean(surfaceType.SupportsDirectMessages),
        SupportsChannelSelection: Boolean(surfaceType.SupportsChannelSelection),
        IsEnabled: isEnabled,
        IsActiveOnOtherAccount: prefBoundToOther,
        IncludeDirectMessages: includeDirectMessages,
        DailyCostCapUSD: Number.isFinite(dailyCap) ? dailyCap : defaultCap,
        DefaultDailyCostCapUSD: Number.isFinite(defaultCap) ? defaultCap : DEFAULT_SURFACE_DAILY_COST_CAP_USD,
        DailySpendUSD: Number(pref?.DailySpendUSD ?? 0),
        ExclusionsCount: CountWorkSurfaceExclusions(pref?.ExclusionsJSON),
        SelectedChannelsCount: CountWorkSurfaceSelectedChannels(pref?.SelectedChannelsJSON),
        AdminOptedInByName: pref?.AdminOptedInByUser?.trim() || null,
        AdminOptedInAt: pref?.AdminOptedInAt ?? null,
        UserOptedOutAt: pref?.UserOptedOutAt ?? null,
        LastSyncedAt: pref?.LastSyncedAt ?? null,
        LastError: pref?.LastError?.trim() || null,
        MissingDirectMessageScopes: missingDmScopes,
        NeedsDirectMessageScopeUpdate: Boolean(surfaceType.SupportsDirectMessages) && missingDmScopes.length > 0,
    };
}

/**
 * Maps org-enabled `MJ: Work Surface Types` and the signed-in user's `MJ: User Work Surface Preferences`
 * onto a single active Connected Account (1:M). Returns `[]` for disconnected/inactive accounts or
 * providers with no enabled work surfaces.
 */
export function BuildAccountWorkSurfaceItems(
    account: MJUserConnectedAccountEntity,
    accountType: ConnectedAccountTypeCatalogItem | null,
    surfaceTypes: readonly MJWorkSurfaceTypeEntity[],
    preferences: readonly MJUserWorkSurfacePreferenceEntity[]
): AccountWorkSurfaceControlItem[] {
    const isOrgDisabled = Boolean(accountType && !accountType.EnabledForOrg);
    if (account.Status !== 'Connected' || isOrgDisabled || surfaceTypes.length === 0) {
        return [];
    }

    const prefBySurfaceId = new UUIDMap<MJUserWorkSurfacePreferenceEntity>();
    for (const pref of preferences) {
        prefBySurfaceId.Set(pref.WorkSurfaceTypeID, pref);
    }

    const matched = surfaceTypes
        .filter((st) => DoesWorkSurfaceMatchAccount(st, account, accountType))
        .map((st) => projectSingleWorkSurfaceItem(st, prefBySurfaceId.Get(st.ID) ?? null, account, accountType));

    matched.sort((a, b) => {
        const orderA = WORK_SURFACE_CATEGORY_ORDER[a.Category] ?? 99;
        const orderB = WORK_SURFACE_CATEGORY_ORDER[b.Category] ?? 99;
        if (orderA !== orderB) {
            return orderA - orderB;
        }
        return a.Name.localeCompare(b.Name);
    });

    return matched;
}
