import { type IMetadataProvider, LogWarning, ResolveMJAPIURL, RunView } from '@memberjunction/core';
import {
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, TrimTrailingSlashes, UUIDMap } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
    BuildBindingTargetOptions,
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountFetchContext,
    type ConnectedAccountTypeCatalogItem,
    ExecuteConnectedAccountFetch,
    FindBindingForTarget,
    FormatConnectedAccountNetworkError,
    MergeConnectedAccountTypeCatalog,
    type RawConnectedAccountProviderAvailability,
    RedactConnectedAccountSecret,
    type SimpleAgentBindingRow,
    type SimpleApplicationBindingRow,
} from './connected-accounts-helpers';
import type { AccountWorkSurfaceControlItem } from './connected-accounts-work-surfaces.helpers';

/** Resolved MJAPI REST endpoint base URL and bearer token extracted from `GraphQLDataProvider`. */
export interface ConnectedAccountApiConnection {
    BaseUrl: string;
    Token: string;
}

/** Resolves MJAPI base URL and bearer token from `provider` (`GraphQLDataProvider`), returning `null` if unavailable. */
export function ResolveConnectedAccountsApiConnection(
    provider: IMetadataProvider
): ConnectedAccountApiConnection | null {
    if (!(provider instanceof GraphQLDataProvider)) {
        return null;
    }
    const cfg = provider.ConfigData;
    const explicitUrl = ResolveMJAPIURL(cfg?.MJAPIURL);
    const fallbackUrl = cfg?.URL ? TrimTrailingSlashes(cfg.URL.replace(/\/graphql\/?$/i, '')) : '';
    const baseUrl = explicitUrl || fallbackUrl;
    const token = cfg?.Token?.trim() ?? '';
    if (!baseUrl || !token) {
        return null;
    }
    return { BaseUrl: TrimTrailingSlashes(baseUrl), Token: token };
}

/**
 * JSON fields read from `/oauth/connected-accounts/*` responses.
 * Non-exported so members keep the camelCase wire format used by MJAPI and upstream proxies.
 */
interface ConnectedAccountApiBody {
    authorizeUrl?: string;
    launchUrl?: string;
    success?: boolean;
    connectedAccountId?: string | null;
    enabledForOrg?: boolean;
    errorMessage?: string;
    error?: string;
    message?: string;
    providers?: RawConnectedAccountProviderAvailability[];
}

/** Options for {@link FetchConnectedAccountProviders}. */
export interface FetchConnectedAccountProvidersOptions {
    /** Invoked with a sanitized, user-actionable diagnostic message if the provider catalog request fails. */
    OnError?: (message: string) => void;
}

/** Fetches live server readiness metadata from `GET /oauth/connected-accounts/providers`. Fails soft to empty map. */
export async function FetchConnectedAccountProviders(
    conn: ConnectedAccountApiConnection,
    options?: FetchConnectedAccountProvidersOptions
): Promise<UUIDMap<RawConnectedAccountProviderAvailability>> {
    const map = new UUIDMap<RawConnectedAccountProviderAvailability>();
    const context: ConnectedAccountFetchContext = {
        BaseUrl: conn.BaseUrl,
        Token: conn.Token,
        ActionDescription: 'load connected account providers',
    };
    try {
        const resp = await ExecuteConnectedAccountFetch(
            `${conn.BaseUrl}/oauth/connected-accounts/providers`,
            {
                method: 'GET',
                credentials: 'include',
                headers: { Authorization: `Bearer ${conn.Token}`, Accept: 'application/json' },
            },
            context
        );
        if (!resp.ok) {
            const body = await readConnectedAccountApiBody(resp);
            const message = connectedAccountFailureMessage(
                resp,
                body,
                'Unable to load connected account providers.',
                conn.Token
            );
            logProviderCatalogWarning(message, conn.Token);
            options?.OnError?.(message);
            return map;
        }
        const body = await readConnectedAccountApiBody(resp);
        for (const item of body?.providers ?? []) {
            if (item.typeId) {
                map.Set(item.typeId, item);
            }
        }
    } catch (error) {
        const detail =
            error instanceof Error ? error.message : FormatConnectedAccountNetworkError(context);
        const safeDetail = sanitizeCatalogLogDetail(detail, conn.Token);
        logProviderCatalogWarning(safeDetail, conn.Token);
        options?.OnError?.(safeDetail);
    }
    return map;
}

/** Starts an OAuth authorization flow via `POST /oauth/connected-accounts/:typeCode/start`. */
export async function StartConnectedAccountOAuth(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    typeName: string,
    body: {
        Origin: string;
        AccountId: string | null;
        Label: string | null;
        Scopes?: string | null;
        RequestedScopes?: readonly string[];
    }
): Promise<{ AuthorizeUrl: string; LaunchUrl: string | null }> {
    const payload: Record<string, unknown> = {
        origin: body.Origin,
        accountId: body.AccountId,
        label: body.Label,
    };
    if (body.Scopes && body.Scopes.trim()) {
        payload['scopes'] = body.Scopes.trim();
    }
    if (body.RequestedScopes && body.RequestedScopes.length > 0) {
        payload['requestedScopes'] = [...body.RequestedScopes];
    }
    const response = await ExecuteConnectedAccountFetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/start`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify(payload),
        },
        {
            BaseUrl: conn.BaseUrl,
            Token: conn.Token,
            ActionDescription: `start ${typeName} connection flow`,
        }
    );
    const data = await readConnectedAccountApiBody(response);
    if (!response.ok || !data?.authorizeUrl) {
        throw new Error(
            connectedAccountFailureMessage(
                response,
                data,
                `Unable to start ${typeName} connection flow.`,
                conn.Token
            )
        );
    }
    return {
        AuthorizeUrl: data.authorizeUrl,
        LaunchUrl: data.launchUrl ?? null,
    };
}

/** Submits API key / PAT credentials via `POST /oauth/connected-accounts/:typeCode/connect-secret`. */
export async function SubmitConnectedAccountSecret(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    typeName: string,
    body: { Fields: Record<string, string>; Label: string | null; AccountId: string | null }
): Promise<{ ConnectedAccountId: string | null }> {
    const response = await ExecuteConnectedAccountFetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/connect-secret`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({
                fields: body.Fields,
                label: body.Label,
                accountId: body.AccountId,
            }),
        },
        {
            BaseUrl: conn.BaseUrl,
            Token: conn.Token,
            ActionDescription: `connect ${typeName}`,
        }
    );
    const data = await readConnectedAccountApiBody(response);
    if (!response.ok || data?.success !== true) {
        throw new Error(
            connectedAccountFailureMessage(response, data, `Unable to connect ${typeName}.`, conn.Token)
        );
    }
    return {
        ConnectedAccountId: data.connectedAccountId ?? null,
    };
}

/** Revokes & purges tokens for a personal connected account via `POST /oauth/connected-accounts/:typeCode/disconnect`. */
export async function DisconnectConnectedAccount(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    typeName: string,
    accountId: string
): Promise<void> {
    const resp = await ExecuteConnectedAccountFetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/disconnect`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({ accountId }),
        },
        {
            BaseUrl: conn.BaseUrl,
            Token: conn.Token,
            ActionDescription: `disconnect ${typeName}`,
        }
    );
    if (!resp.ok) {
        const body = await readConnectedAccountApiBody(resp);
        throw new Error(
            connectedAccountFailureMessage(resp, body, `Unable to disconnect ${typeName}.`, conn.Token)
        );
    }
}

/** Toggles org-wide enablement via `POST /oauth/connected-accounts/:typeCode/org-enabled` (Owner only). */
export async function SetConnectedAccountOrgEnabled(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    typeName: string,
    enabled: boolean
): Promise<boolean> {
    const resp = await ExecuteConnectedAccountFetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/org-enabled`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({ enabled }),
        },
        {
            BaseUrl: conn.BaseUrl,
            Token: conn.Token,
            ActionDescription: `update '${typeName}'`,
        }
    );
    const data = await readConnectedAccountApiBody(resp);
    if (!resp.ok || data?.success !== true) {
        throw new Error(
            connectedAccountFailureMessage(resp, data, `Failed to update '${typeName}'.`, conn.Token)
        );
    }
    return Boolean(data.enabledForOrg);
}

/**
 * Reads a JSON object from `response` without throwing on an empty or HTML body.
 * Returns null when the payload is missing, non-JSON, an array, or not an object.
 */
async function readConnectedAccountApiBody(response: Response): Promise<ConnectedAccountApiBody | null> {
    try {
        const raw: object | null = await response.json();
        if (!isConnectedAccountApiBody(raw)) {
            return null;
        }
        return normalizeConnectedAccountApiBody(raw);
    } catch {
        return null;
    }
}

function isConnectedAccountApiBody(value: object | null): value is ConnectedAccountApiBody {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeConnectedAccountApiBody(raw: ConnectedAccountApiBody): ConnectedAccountApiBody {
    return {
        authorizeUrl: optionalApiString(raw.authorizeUrl),
        launchUrl: optionalApiString(raw.launchUrl),
        success: typeof raw.success === 'boolean' ? raw.success : undefined,
        connectedAccountId: normalizeConnectedAccountId(raw.connectedAccountId),
        enabledForOrg: typeof raw.enabledForOrg === 'boolean' ? raw.enabledForOrg : undefined,
        errorMessage: optionalApiString(raw.errorMessage),
        error: optionalApiString(raw.error),
        message: optionalApiString(raw.message),
        providers: normalizeProviderAvailability(raw.providers),
    };
}

function optionalApiString(value: string | undefined): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || containsHtmlMarkup(trimmed)) {
        return undefined;
    }
    return trimmed;
}

function normalizeConnectedAccountId(value: string | null | undefined): string | null | undefined {
    if (value === null) {
        return null;
    }
    return typeof value === 'string' ? value : undefined;
}

function normalizeProviderAvailability(
    value: RawConnectedAccountProviderAvailability[] | undefined
): RawConnectedAccountProviderAvailability[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const providers: RawConnectedAccountProviderAvailability[] = [];
    for (const item of value) {
        if (isProviderAvailability(item)) {
            providers.push(item);
        }
    }
    return providers;
}

function isProviderAvailability(
    value: RawConnectedAccountProviderAvailability | null
): value is RawConnectedAccountProviderAvailability {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        typeof value.typeId === 'string' &&
        value.typeId.trim().length > 0
    );
}

/**
 * Prefers a trimmed `errorMessage`, then `error`, then `message`.
 * Appends `(HTTP <status>)` only when the response failed and the status is positive.
 * A successful HTTP status with `success: false` keeps the server text unchanged.
 */
function connectedAccountFailureMessage(
    response: Response,
    body: ConnectedAccountApiBody | null,
    fallback: string,
    secret: string
): string {
    const extracted = body?.errorMessage || body?.error || body?.message || fallback;
    return appendHttpStatus(RedactConnectedAccountSecret(extracted, secret), response);
}

function appendHttpStatus(message: string, response: Response): string {
    if (response.ok || !(response.status > 0)) {
        return message;
    }
    const statusLabel = `HTTP ${response.status}`;
    if (message.includes(statusLabel)) {
        return message;
    }
    return `${message} (${statusLabel})`;
}

function logProviderCatalogWarning(detail: string, token: string): void {
    const safeDetail = sanitizeCatalogLogDetail(detail, token);
    LogWarning(
        `Connected account provider catalog request failed (${safeDetail}). Falling back to entity metadata.`,
        'ConnectedAccounts'
    );
}

function sanitizeCatalogLogDetail(detail: string, token: string): string {
    const redacted = RedactConnectedAccountSecret(detail, token);
    if (containsHtmlMarkup(redacted)) {
        return 'non-JSON response';
    }
    return redacted;
}

function containsHtmlMarkup(value: string): boolean {
    return /<!doctype\s+html\b|<html\b|<body\b|<head\b|<\/?[a-z][^<>]*>/i.test(value);
}

/** Loaded state snapshot returned by {@link LoadConnectedAccountsDashboardData}. */
export interface LoadedConnectedAccountsDashboardData {
    AccountTypes: ConnectedAccountTypeCatalogItem[];
    ConnectedAccounts: MJUserConnectedAccountEntity[];
    AccountBindings: MJUserConnectedAccountBindingEntity[];
    AgentTargets: ConnectedAccountBindingTargetOption[];
    ApplicationTargets: ConnectedAccountBindingTargetOption[];
    WorkSurfaceTypes: MJWorkSurfaceTypeEntity[];
    WorkSurfacePreferences: MJUserWorkSurfacePreferenceEntity[];
    ProviderCatalogError?: string | null;
}

/** Batch-loads connected account types, user's own accounts/bindings, work surfaces, targets, and live server readiness. */
export async function LoadConnectedAccountsDashboardData(
    md: IMetadataProvider
): Promise<LoadedConnectedAccountsDashboardData> {
    const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
    const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
    const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
    const applicationsEntityId = md.EntityByName('MJ: Applications')?.ID ?? null;
    const rv = RunView.FromMetadataProvider(md);

    const [typesRes, accountsRes, bindingsRes, agentsRes, appsRes, surfaceTypesRes, surfacePrefsRes] =
        await rv.RunViews([
            {
                EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                ExtraFilter: `Status='Active'`,
                OrderBy: 'Category ASC, Name ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: ownerFilter,
                OrderBy: 'Type ASC, Label ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                ExtraFilter: ownerFilter,
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `Status='Active'`,
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name', 'ParentID', 'BaseAgentID', 'OwnerUserID', 'IconClass'],
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Applications',
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name', 'Description', 'Icon'],
                ResultType: 'simple',
            },
            {
                EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                ExtraFilter: 'IsActive = 1 AND IsEnabledForOrg = 1',
                OrderBy: 'Category ASC, Name ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: ownerFilter,
                ResultType: 'entity_object',
            },
        ]);

    const typeEntities = typesRes.Success ? (typesRes.Results as MJUserConnectedAccountTypeEntity[]) : [];
    const connectedAccounts = accountsRes.Success
        ? (accountsRes.Results as MJUserConnectedAccountEntity[])
        : [];
    const accountBindings = bindingsRes.Success
        ? (bindingsRes.Results as MJUserConnectedAccountBindingEntity[])
        : [];
    const agents = agentsRes.Success ? (agentsRes.Results as SimpleAgentBindingRow[]) : [];
    const apps = appsRes.Success ? (appsRes.Results as SimpleApplicationBindingRow[]) : [];
    if (!surfaceTypesRes?.Success) {
        throw new Error(
            `Failed to load work surface types: ${surfaceTypesRes?.ErrorMessage || 'unknown error'}`
        );
    }
    if (!surfacePrefsRes?.Success) {
        throw new Error(
            `Failed to load work surface preferences: ${surfacePrefsRes?.ErrorMessage || 'unknown error'}`
        );
    }
    const workSurfaceTypes = (surfaceTypesRes.Results ?? []) as MJWorkSurfaceTypeEntity[];
    const workSurfacePreferences = (surfacePrefsRes.Results ?? []) as MJUserWorkSurfacePreferenceEntity[];
    const targets = BuildBindingTargetOptions({
        Agents: agents,
        Applications: apps,
        AiAgentsEntityId: aiAgentsEntityId,
        ApplicationsEntityId: applicationsEntityId,
        CurrentUserId: currentUserId,
    });

    let providerCatalogError: string | null = null;
    const conn = ResolveConnectedAccountsApiConnection(md);
    const availabilityMap = conn
        ? await FetchConnectedAccountProviders(conn, {
              OnError: (message) => {
                  providerCatalogError = message;
              },
          })
        : new UUIDMap<RawConnectedAccountProviderAvailability>();
    return {
        AccountTypes: MergeConnectedAccountTypeCatalog(typeEntities, availabilityMap),
        ConnectedAccounts: connectedAccounts,
        AccountBindings: accountBindings,
        AgentTargets: targets.AgentTargets,
        ApplicationTargets: targets.ApplicationTargets,
        WorkSurfaceTypes: workSurfaceTypes,
        WorkSurfacePreferences: workSurfacePreferences,
        ProviderCatalogError: providerCatalogError,
    };
}

/** Creates or deletes a binding row linking `account` to `target` for `md.CurrentUser`. */
export async function ToggleAccountTargetBindingRecord(
    md: IMetadataProvider,
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    account: MJUserConnectedAccountEntity,
    target: ConnectedAccountBindingTargetOption
): Promise<void> {
    const currentUser = md.CurrentUser;
    if (!currentUser?.ID) {
        throw new Error('No authenticated user session.');
    }
    const existing = FindBindingForTarget(
        bindings,
        account.ID,
        target.EntityID,
        target.EntityName,
        target.RecordID
    );
    if (existing) {
        const deleted = await existing.Delete();
        if (!deleted) {
            throw new Error(existing.LatestResult?.CompleteMessage || 'Failed to remove binding.');
        }
        return;
    }
    const binding = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
        USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
        currentUser
    );
    binding.UserConnectedAccountID = account.ID;
    binding.UserID = currentUser.ID;
    binding.TargetEntityID = target.EntityID;
    binding.TargetRecordID = target.RecordID;
    binding.IsEnabled = true;
    binding.AllowedScopesJSON = null;
    const saved = await binding.Save();
    if (!saved) {
        throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to add binding.');
    }
}

/** Extracts the richest error message from a failed `BaseEntity.Save()` result. */
function formatEntitySaveFailure(entity: MJUserWorkSurfacePreferenceEntity, fallback: string): string {
    return entity.LatestResult?.CompleteMessage || entity.LatestResult?.Message || fallback;
}

/** Reverts dirty in-memory mutations on an existing preference entity when a save fails. */
function revertPreferenceSafely(entity: MJUserWorkSurfacePreferenceEntity): void {
    if (typeof entity.Revert === 'function') {
        entity.Revert();
    }
}

/**
 * Persists `pref.Save()` and guarantees an existing entity is reverted in memory if `Save()`
 * returns `false` or throws, preventing dirty failed state from leaking across subsequent interactions.
 */
async function persistPreferenceOrRevert(
    pref: MJUserWorkSurfacePreferenceEntity,
    isNew: boolean,
    fallbackError: string
): Promise<MJUserWorkSurfacePreferenceEntity> {
    let saved = false;
    try {
        saved = await pref.Save();
    } catch (error) {
        if (!isNew) {
            revertPreferenceSafely(pref);
        }
        throw error;
    }
    if (!saved) {
        const message = formatEntitySaveFailure(pref, fallbackError);
        if (!isNew) {
            revertPreferenceSafely(pref);
        }
        throw new Error(message);
    }
    return pref;
}

/**
 * Creates or updates the signed-in user's `MJ: User Work Surface Preferences` row for
 * `(Account, Surface)` without touching any server-managed fields (`UserOptedOutAt`,
 * `AdminOptedIn*`, `SyncCursor`, `SubscriptionID`, `DailySpend*`).
 *
 * Honoring Sponsor Ruling R3 and `UQ_UserWorkSurfacePreference_User_Surface`:
 * - Refuses mutating a preference currently active on another `Connected` account.
 * - Permits claiming an unbound enabled preference or one bound to an inactive (`Expired`/`Error`) account.
 * - Only surfaces with `SupportsDirectMessages === true` may set `IncludeDirectMessages = true`.
 * - New rows default `IncludeDirectMessages = false` unless the owning user explicitly opts in.
 * - Reverts dirty in-memory fields on existing rows if `Save()` fails or throws.
 */
export async function SaveWorkSurfacePreferenceToggle(
    md: IMetadataProvider,
    params: {
        Account: MJUserConnectedAccountEntity;
        Surface: AccountWorkSurfaceControlItem;
        IsEnabled: boolean;
        IncludeDirectMessages?: boolean;
    }
): Promise<MJUserWorkSurfacePreferenceEntity> {
    const currentUser = md.CurrentUser;
    if (!currentUser?.ID) {
        throw new Error('No authenticated user session.');
    }
    if (params.Surface.IsActiveOnOtherAccount) {
        throw new Error(
            `${params.Surface.Name} is currently enabled on another connected account. Turn it off there first.`
        );
    }

    const isNew = !params.Surface.Preference;
    const pref =
        params.Surface.Preference ??
        (await md.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            currentUser
        ));

    if (isNew) {
        pref.UserID = currentUser.ID;
        pref.WorkSurfaceTypeID = params.Surface.SurfaceTypeId;
        const surfaceDefaultCap = Number(
            params.Surface.SurfaceType.DefaultDailyCostCapUSD ?? DEFAULT_SURFACE_DAILY_COST_CAP_USD
        );
        pref.DailyCostCapUSD = Number.isFinite(surfaceDefaultCap)
            ? surfaceDefaultCap
            : DEFAULT_SURFACE_DAILY_COST_CAP_USD;
    }
    if (isNew || params.IsEnabled) {
        pref.UserConnectedAccountID = params.Account.ID;
    }

    pref.IsEnabled = params.IsEnabled;
    if (!params.IsEnabled) {
        pref.IncludeDirectMessages = false;
    } else if (params.IncludeDirectMessages !== undefined) {
        pref.IncludeDirectMessages = params.Surface.SupportsDirectMessages
            ? params.IncludeDirectMessages
            : false;
    } else if (isNew) {
        pref.IncludeDirectMessages = false;
    }

    return persistPreferenceOrRevert(
        pref,
        isNew,
        `Failed to update ${params.Surface.Name} preference.`
    );
}
