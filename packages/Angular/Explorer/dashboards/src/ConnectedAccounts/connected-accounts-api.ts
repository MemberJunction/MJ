import { BaseEngineRegistry, type IMetadataProvider, LogWarning, ResolveMJAPIURL, RunView, type RunViewParams } from '@memberjunction/core';
import {
    ApplyOptInInboxChannelOrgSettings,
    ValidateAllowedScopes,
    type BatchCommitResult,
    type BindingChangeOperation,
    type InboxAccountLite,
    type InboxChannelTypeLite,
} from '@memberjunction/connected-accounts-core';
import {
    CanUserManageOrganizationConnectors,
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    MJAIAgentActionEntity,
    MJAIAgentSkillEntity,
    type MJInboxAccountEntity,
    type MJInboxChannelTypeEntity,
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
import {
    EscapeSQLString,
    GroupByUUID,
    IndexByUUID,
    TrimTrailingSlashes,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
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
    SerializeBindingAllowedScopes,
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
    isActive?: boolean;
    errorMessage?: string;
    error?: string;
    message?: string;
    providers?: RawConnectedAccountProviderAvailability[];
    inboxChannelOrgEnabled?: Record<string, boolean>;
}

/** Options for {@link FetchConnectedAccountProviders}. */
export interface FetchConnectedAccountProvidersOptions {
    /** Invoked with a sanitized, user-actionable diagnostic message if the provider catalog request fails. */
    OnError?: (message: string) => void;
    /** Optional callback receiving server-evaluated org opt-in flags for Inbox channel drivers (e.g. `{ GoogleChat: true }`). */
    OnInboxChannelOrgSettings?: (settings: Record<string, boolean>) => void;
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
        if (body?.inboxChannelOrgEnabled) {
            options?.OnInboxChannelOrgSettings?.(body.inboxChannelOrgEnabled);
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
 * Toggles org-wide enablement (`MJ: Inbox Channel Types.IsActive`) for a linked Unified Inbox
 * channel (e.g., Google Chat under Google Workspace) via
 * `POST /oauth/connected-accounts/:typeCode/inbox-channels/:channelTypeId/org-enabled`.
 */
export async function SetInboxChannelTypeOrgEnabled(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    channelTypeId: string,
    channelDisplayName: string,
    enabled: boolean
): Promise<boolean> {
    const resp = await ExecuteConnectedAccountFetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/inbox-channels/${encodeURIComponent(channelTypeId)}/org-enabled`,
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
            ActionDescription: `update '${channelDisplayName}'`,
        }
    );
    const data = await readConnectedAccountApiBody(resp);
    if (!resp.ok || data?.success !== true) {
        throw new Error(
            connectedAccountFailureMessage(resp, data, `Failed to update '${channelDisplayName}'.`, conn.Token)
        );
    }
    return Boolean(data.isActive);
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
        isActive: typeof raw.isActive === 'boolean' ? raw.isActive : undefined,
        errorMessage: optionalApiString(raw.errorMessage),
        error: optionalApiString(raw.error),
        message: optionalApiString(raw.message),
        providers: normalizeProviderAvailability(raw.providers),
        inboxChannelOrgEnabled: normalizeInboxChannelOrgEnabled(raw.inboxChannelOrgEnabled),
    };
}

function normalizeInboxChannelOrgEnabled(
    value: Record<string, boolean> | undefined
): Record<string, boolean> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const out: Record<string, boolean> = {};
    for (const [driver, enabled] of Object.entries(value)) {
        if (typeof enabled === 'boolean') {
            out[driver] = enabled;
        }
    }
    return out;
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
    InboxChannelTypes: InboxChannelTypeLite[];
    InboxAccounts: InboxAccountLite[];
    ProviderCatalogError?: string | null;
}

/** Batch-loads connected account types, user's own accounts/bindings, work surfaces, targets, and live server readiness. */
export async function LoadConnectedAccountsDashboardData(
    md: IMetadataProvider
): Promise<LoadedConnectedAccountsDashboardData> {
    const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
    const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
    const inboxOwnerFilter = currentUserId ? `OwnerUserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
    const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
    const applicationsEntityId = md.EntityByName('MJ: Applications')?.ID ?? null;
    const hasInboxChannelTypes = Boolean(md.EntityByName('MJ: Inbox Channel Types'));
    const hasInboxAccounts = Boolean(md.EntityByName('MJ: Inbox Accounts'));
    const rv = RunView.FromMetadataProvider(md);

    const viewQueries: RunViewParams[] = [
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
            Fields: ['ID', 'Name', 'Description', 'ParentID', 'BaseAgentID', 'OwnerUserID', 'IconClass'],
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
    ];

    const inboxChannelTypesIndex = hasInboxChannelTypes ? viewQueries.length : -1;
    const canManageOrgConnectors = CanUserManageOrganizationConnectors(md.CurrentUser, md);
    if (hasInboxChannelTypes) {
        viewQueries.push({
            EntityName: 'MJ: Inbox Channel Types',
            ...(canManageOrgConnectors ? {} : { ExtraFilter: 'IsActive = 1' }),
            OrderBy: 'DisplayName ASC',
            Fields: ['ID', 'Name', 'DisplayName', 'DriverClass', 'Description', 'Icon', 'UserConnectedAccountTypeID', 'IsActive'],
            ResultType: 'simple',
        });
    }
    const inboxAccountsIndex = hasInboxAccounts ? viewQueries.length : -1;
    if (hasInboxAccounts) {
        viewQueries.push({
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: inboxOwnerFilter,
            Fields: ['ID', 'ChannelTypeID', 'UserConnectedAccountID', 'DisplayLabel', 'AddressOrHandle', 'IsActive'],
            ResultType: 'simple',
        });
    }

    const viewResults = await rv.RunViews(viewQueries);
    const [typesRes, accountsRes, bindingsRes, agentsRes, appsRes, surfaceTypesRes, surfacePrefsRes] =
        viewResults;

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
    const inboxChannelTypes: InboxChannelTypeLite[] =
        inboxChannelTypesIndex >= 0 && viewResults[inboxChannelTypesIndex]?.Success
            ? (
                  viewResults[inboxChannelTypesIndex]!.Results as Array<
                      Pick<
                          MJInboxChannelTypeEntity,
                          'ID' | 'Name' | 'DisplayName' | 'DriverClass' | 'Description' | 'Icon' | 'UserConnectedAccountTypeID' | 'IsActive'
                      >
                  >
              ).map((ct) => ({
                  ID: ct.ID,
                  Name: ct.Name,
                  DisplayName: ct.DisplayName || ct.Name,
                  DriverClass: ct.DriverClass,
                  Description: ct.Description ?? null,
                  Icon: ct.Icon ?? null,
                  UserConnectedAccountTypeID: ct.UserConnectedAccountTypeID ?? null,
                  IsActive: Boolean(ct.IsActive),
              }))
            : [];
    const inboxAccounts: InboxAccountLite[] =
        inboxAccountsIndex >= 0 && viewResults[inboxAccountsIndex]?.Success
            ? (
                  viewResults[inboxAccountsIndex]!.Results as Array<
                      Pick<
                          MJInboxAccountEntity,
                          'ID' | 'ChannelTypeID' | 'UserConnectedAccountID' | 'DisplayLabel' | 'AddressOrHandle' | 'IsActive'
                      >
                  >
              ).map((acc) => ({
                  ID: acc.ID,
                  ChannelTypeID: acc.ChannelTypeID,
                  UserConnectedAccountID: acc.UserConnectedAccountID ?? null,
                  DisplayLabel: acc.DisplayLabel,
                  AddressOrHandle: acc.AddressOrHandle ?? null,
                  IsActive: Boolean(acc.IsActive),
              }))
            : [];
    const { AgentActionsByAgentId, AgentSkillsByAgentId } = collectCachedAgentCapabilities();
    const targets = BuildBindingTargetOptions({
        Agents: agents,
        Applications: apps,
        AiAgentsEntityId: aiAgentsEntityId,
        ApplicationsEntityId: applicationsEntityId,
        CurrentUserId: currentUserId,
        AgentActionsByAgentId,
        AgentSkillsByAgentId,
    });

    let providerCatalogError: string | null = null;
    let inboxChannelOrgEnabled: Record<string, boolean> = {};
    const conn = ResolveConnectedAccountsApiConnection(md);
    const availabilityMap = conn
        ? await FetchConnectedAccountProviders(conn, {
              OnError: (message) => {
                  providerCatalogError = message;
              },
              OnInboxChannelOrgSettings: (settings) => {
                  inboxChannelOrgEnabled = settings;
              },
          })
        : new UUIDMap<RawConnectedAccountProviderAvailability>();
    const effectiveInboxChannelTypes = ApplyOptInInboxChannelOrgSettings(
        inboxChannelTypes,
        inboxChannelOrgEnabled
    );
    return {
        AccountTypes: MergeConnectedAccountTypeCatalog(typeEntities, availabilityMap),
        ConnectedAccounts: connectedAccounts,
        AccountBindings: accountBindings,
        AgentTargets: targets.AgentTargets,
        ApplicationTargets: targets.ApplicationTargets,
        WorkSurfaceTypes: workSurfaceTypes,
        WorkSurfacePreferences: workSurfacePreferences,
        InboxChannelTypes: effectiveInboxChannelTypes,
        InboxAccounts: inboxAccounts,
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


/** Collects cached agent action & skill names from `BaseEngineRegistry` (zero extra DB queries). */
function collectCachedAgentCapabilities(): {
    AgentActionsByAgentId: UUIDMap<string[]>;
    AgentSkillsByAgentId: UUIDMap<string[]>;
} {
    const actionsMap = new UUIDMap<string[]>();
    const skillsMap = new UUIDMap<string[]>();

    const cachedActions = BaseEngineRegistry.Instance.TryGetCachedRecords<MJAIAgentActionEntity>(
        'MJ: AI Agent Actions',
        { unfilteredOnly: true }
    );
    if (cachedActions) {
        for (const row of cachedActions) {
            if (!row.AgentID || row.Status !== 'Active' || !row.Action?.trim()) {
                continue;
            }
            const list = actionsMap.Get(row.AgentID) ?? [];
            list.push(row.Action.trim());
            actionsMap.Set(row.AgentID, list);
        }
    }

    const cachedSkills = BaseEngineRegistry.Instance.TryGetCachedRecords<MJAIAgentSkillEntity>(
        'MJ: AI Agent Skills',
        { unfilteredOnly: true }
    );
    if (cachedSkills) {
        for (const row of cachedSkills) {
            if (!row.AgentID || row.Status !== 'Active' || !row.Skill?.trim()) {
                continue;
            }
            const list = skillsMap.Get(row.AgentID) ?? [];
            list.push(row.Skill.trim());
            skillsMap.Set(row.AgentID, list);
        }
    }

    return { AgentActionsByAgentId: actionsMap, AgentSkillsByAgentId: skillsMap };
}

/** Extended commit result carrying newly created and deleted entities for immediate cache reconciliation. */
export interface ConnectedAccountBindingBatchCommitResult extends BatchCommitResult {
    CreatedBindings?: readonly MJUserConnectedAccountBindingEntity[];
    DeletedBindingIds?: readonly string[];
}

interface SingleBindingCommitOutcome {
    Key: string;
    BindingId: string | null;
    CreatedBinding?: MJUserConnectedAccountBindingEntity;
    DeletedBindingId?: string;
}

function serializeAllowedScopesForOp(scopes: readonly string[] | null): string | null {
    return scopes === null
        ? SerializeBindingAllowedScopes([], true)
        : SerializeBindingAllowedScopes(scopes, false);
}

function bindingMatchesOperationTarget(
    binding: MJUserConnectedAccountBindingEntity,
    op: BindingChangeOperation,
    targetEntityId: string | null,
    targetEntityName: string,
    currentUserId: string | undefined
): boolean {
    if (!UUIDsEqual(binding.UserConnectedAccountID, op.AccountId)) {
        return false;
    }
    if (!UUIDsEqual(binding.TargetRecordID, op.TargetId)) {
        return false;
    }
    if (currentUserId && binding.UserID && !UUIDsEqual(binding.UserID, currentUserId)) {
        return false;
    }
    const entityMatches =
        (targetEntityId && UUIDsEqual(binding.TargetEntityID, targetEntityId)) ||
        (binding.TargetEntity?.trim().toLowerCase() === targetEntityName.toLowerCase());
    return Boolean(entityMatches);
}

async function resolveExistingBindingForOp(params: {
    Metadata: IMetadataProvider;
    BindingsById: UUIDMap<MJUserConnectedAccountBindingEntity>;
    BindingsByAccount: UUIDMap<MJUserConnectedAccountBindingEntity[]>;
    Operation: BindingChangeOperation;
    TargetEntityId: string | null;
    TargetEntityName: string;
}): Promise<MJUserConnectedAccountBindingEntity | null> {
    const {
        Metadata: md,
        BindingsById,
        BindingsByAccount,
        Operation: op,
        TargetEntityId,
        TargetEntityName,
    } = params;
    const currentUser = md.CurrentUser;
    if (op.BindingId) {
        const cachedById = BindingsById.Get(op.BindingId);
        if (cachedById) {
            if (
                !bindingMatchesOperationTarget(
                    cachedById,
                    op,
                    TargetEntityId,
                    TargetEntityName,
                    currentUser?.ID
                )
            ) {
                throw new Error('Binding identifier does not match the target account or recipient.');
            }
            return cachedById;
        }
    }
    const accountBindings = BindingsByAccount.Get(op.AccountId) ?? [];
    const cachedByTarget = FindBindingForTarget(
        accountBindings,
        op.AccountId,
        TargetEntityId,
        TargetEntityName,
        op.TargetId
    );
    if (cachedByTarget) {
        return cachedByTarget;
    }

    // Cache miss: if we have a concrete BindingId, load it directly from the database and verify
    // strict account + owner + target entity + target record match before mutating or deleting.
    if (op.BindingId && currentUser?.ID) {
        const loaded = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
            USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
            currentUser
        );
        const ok = await loaded.Load(op.BindingId);
        if (ok) {
            if (
                !bindingMatchesOperationTarget(
                    loaded,
                    op,
                    TargetEntityId,
                    TargetEntityName,
                    currentUser.ID
                )
            ) {
                throw new Error('Binding identifier does not match the target account or recipient.');
            }
            return loaded;
        }
    }

    // Verify directly in DB on unbind or bind cache miss (including stale BindingId) so stale caches
    // never skip a revocation or insert a duplicate binding row.
    if ((op.Action === 'unbind' || op.Action === 'bind') && currentUser?.ID) {
        const rv = RunView.FromMetadataProvider(md);
        const entityFilter = TargetEntityId
            ? ` AND TargetEntityID='${EscapeSQLString(TargetEntityId)}'`
            : '';
        const lookup = await rv.RunView<MJUserConnectedAccountBindingEntity>({
            EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(op.AccountId)}' AND UserID='${EscapeSQLString(currentUser.ID)}' AND TargetRecordID='${EscapeSQLString(op.TargetId)}'${entityFilter}`,
            MaxRows: 1,
            ResultType: 'entity_object',
        });
        if (!lookup.Success) {
            if (op.Action === 'unbind') {
                throw new Error(lookup.ErrorMessage || 'Failed to verify existing binding before removal.');
            }
            return null;
        }
        const matched = lookup.Results.find((row) =>
            bindingMatchesOperationTarget(row, op, TargetEntityId, TargetEntityName, currentUser.ID)
        );
        return matched ?? null;
    }
    return null;
}

async function commitSingleBindingOperation(params: {
    Metadata: IMetadataProvider;
    BindingsById: UUIDMap<MJUserConnectedAccountBindingEntity>;
    BindingsByAccount: UUIDMap<MJUserConnectedAccountBindingEntity[]>;
    Operation: BindingChangeOperation;
    AiAgentsEntityId: string | null;
    ApplicationsEntityId: string | null;
}): Promise<SingleBindingCommitOutcome> {
    const {
        Metadata: md,
        BindingsById,
        BindingsByAccount,
        Operation: op,
        AiAgentsEntityId,
        ApplicationsEntityId,
    } = params;
    const currentUser = md.CurrentUser;
    if (!currentUser?.ID) {
        throw new Error('No authenticated user session.');
    }

    if (op.Action === 'bind' || (op.Action === 'update' && op.ScopesChanged)) {
        const validation = ValidateAllowedScopes(op.AllowedScopes);
        if (!validation.Valid) {
            throw new Error(validation.ErrorMessage || 'Invalid OAuth scope configuration.');
        }
    }

    const targetEntityName = op.Kind === 'agent' ? 'MJ: AI Agents' : 'MJ: Applications';
    const targetEntityId = op.Kind === 'agent' ? AiAgentsEntityId : ApplicationsEntityId;
    const existing = await resolveExistingBindingForOp({
        Metadata: md,
        BindingsById,
        BindingsByAccount,
        Operation: op,
        TargetEntityId: targetEntityId,
        TargetEntityName: targetEntityName,
    });

    if (op.Action === 'unbind') {
        if (!existing) {
            if (op.BindingId) {
                throw new Error('Could not locate existing binding to remove. Please refresh and retry.');
            }
            return { Key: op.Key, BindingId: null };
        }
        const deletedId = existing.ID;
        const deleted = await existing.Delete();
        if (!deleted) {
            throw new Error(existing.LatestResult?.CompleteMessage || 'Failed to remove binding.');
        }
        return { Key: op.Key, BindingId: null, DeletedBindingId: deletedId };
    }

    if (existing) {
        existing.IsEnabled = op.IsEnabled;
        if (op.ScopesChanged) {
            existing.AllowedScopesJSON = serializeAllowedScopesForOp(op.AllowedScopes);
        }
        let saved = false;
        try {
            saved = await existing.Save();
        } catch (error) {
            existing.Revert();
            throw error;
        }
        if (!saved) {
            const msg = existing.LatestResult?.CompleteMessage || 'Failed to update binding.';
            existing.Revert();
            throw new Error(msg);
        }
        return { Key: op.Key, BindingId: existing.ID };
    }

    if (op.Action === 'update' && op.BindingId) {
        throw new Error('Could not locate existing binding to update. Please refresh and retry.');
    }

    if (!targetEntityId) {
        throw new Error(`Entity metadata unavailable for ${targetEntityName}.`);
    }
    const binding = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
        USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
        currentUser
    );
    binding.UserConnectedAccountID = op.AccountId;
    binding.UserID = currentUser.ID;
    binding.TargetEntityID = targetEntityId;
    binding.TargetRecordID = op.TargetId;
    binding.IsEnabled = op.IsEnabled;
    binding.AllowedScopesJSON = serializeAllowedScopesForOp(op.AllowedScopes);
    const saved = await binding.Save();
    if (!saved) {
        throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to save binding.');
    }
    return { Key: op.Key, BindingId: binding.ID, CreatedBinding: binding };
}

/**
 * Synchronously merges newly created and deleted binding entities into a host's local binding list
 * so rapid consecutive batch commits always operate against up-to-date entities.
 */
export function MergeCommittedBindingsIntoList(
    current: readonly MJUserConnectedAccountBindingEntity[],
    result: ConnectedAccountBindingBatchCommitResult
): MJUserConnectedAccountBindingEntity[] {
    const deletedSet = new UUIDSet(result.DeletedBindingIds ?? []);
    const next = current.filter((b) => !deletedSet.Has(b.ID));
    const existingIds = new UUIDSet(next.map((b) => b.ID));
    for (const created of result.CreatedBindings ?? []) {
        if (!existingIds.Has(created.ID)) {
            existingIds.Add(created.ID);
            next.push(created);
        }
    }
    return next;
}

/**
 * Commits a debounced batch of connected account binding operations via `BaseEntity.Save()` /
 * `BaseEntity.Delete()` with per-record partial-failure reconciliation, strict scope validation,
 * and DB fallback loading so retrying or back-to-back batches never duplicate rows or silently skip revocations.
 */
export async function CommitConnectedAccountBindingBatch(
    md: IMetadataProvider,
    existingBindings: readonly MJUserConnectedAccountBindingEntity[],
    operations: readonly BindingChangeOperation[]
): Promise<ConnectedAccountBindingBatchCommitResult> {
    if (operations.length === 0) {
        return { Success: true };
    }
    const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
    const applicationsEntityId = md.EntityByName('MJ: Applications')?.ID ?? null;
    const bindingsById = IndexByUUID(existingBindings, (b) => b.ID);
    const bindingsByAccount = GroupByUUID(existingBindings, (b) => b.UserConnectedAccountID);

    const settled = await Promise.allSettled(
        operations.map((op) =>
            commitSingleBindingOperation({
                Metadata: md,
                BindingsById: bindingsById,
                BindingsByAccount: bindingsByAccount,
                Operation: op,
                AiAgentsEntityId: aiAgentsEntityId,
                ApplicationsEntityId: applicationsEntityId,
            })
        )
    );

    const committedKeys: string[] = [];
    const updatedBindingIds = new Map<string, string | null>();
    const createdBindings: MJUserConnectedAccountBindingEntity[] = [];
    const deletedBindingIds: string[] = [];
    const errors: string[] = [];

    for (const outcome of settled) {
        if (outcome.status === 'fulfilled') {
            committedKeys.push(outcome.value.Key);
            updatedBindingIds.set(outcome.value.Key, outcome.value.BindingId);
            if (outcome.value.CreatedBinding) {
                createdBindings.push(outcome.value.CreatedBinding);
            }
            if (outcome.value.DeletedBindingId) {
                deletedBindingIds.push(outcome.value.DeletedBindingId);
            }
        } else {
            const msg =
                outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
            errors.push(msg);
        }
    }

    if (errors.length === 0) {
        return {
            Success: true,
            CommittedOperationKeys: committedKeys,
            UpdatedBindingIds: updatedBindingIds,
            CreatedBindings: createdBindings,
            DeletedBindingIds: deletedBindingIds,
        };
    }

    const summary =
        errors.length === 1
            ? errors[0]!
            : `${errors.length} of ${operations.length} binding updates failed: ${errors[0]!}`;
    return {
        Success: false,
        ErrorMessage: summary,
        CommittedOperationKeys: committedKeys,
        UpdatedBindingIds: updatedBindingIds,
        CreatedBindings: createdBindings,
        DeletedBindingIds: deletedBindingIds,
    };
}
