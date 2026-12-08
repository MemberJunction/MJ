import { type IMetadataProvider, ResolveMJAPIURL, RunView } from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, TrimTrailingSlashes, UUIDMap } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
    BuildBindingTargetOptions,
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountTypeCatalogItem,
    FindBindingForTarget,
    MergeConnectedAccountTypeCatalog,
    type RawConnectedAccountProviderAvailability,
    type SimpleAgentBindingRow,
    type SimpleApplicationBindingRow,
} from './connected-accounts-helpers';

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

/** Fetches live server readiness metadata from `GET /oauth/connected-accounts/providers`. Fails soft to empty map. */
export async function FetchConnectedAccountProviders(
    conn: ConnectedAccountApiConnection
): Promise<UUIDMap<RawConnectedAccountProviderAvailability>> {
    const map = new UUIDMap<RawConnectedAccountProviderAvailability>();
    try {
        const resp = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/providers`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${conn.Token}`, Accept: 'application/json' },
        });
        if (!resp.ok) {
            return map;
        }
        const data = (await resp.json()) as { providers?: RawConnectedAccountProviderAvailability[] };
        for (const item of data.providers ?? []) {
            if (item.typeId) {
                map.Set(item.typeId, item);
            }
        }
    } catch {
        // Non-fatal: fall back to entity metadata when REST endpoint is unreachable.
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
    const response = await fetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/start`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify(payload),
        }
    );
    const data = (await response.json().catch(() => ({}))) as {
        authorizeUrl?: string;
        launchUrl?: string;
        errorMessage?: string;
    };
    if (!response.ok || !data.authorizeUrl) {
        throw new Error(data.errorMessage || `Unable to start ${typeName} connection flow.`);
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
    const response = await fetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/connect-secret`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({
                fields: body.Fields,
                label: body.Label,
                accountId: body.AccountId,
            }),
        }
    );
    const data = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        connectedAccountId?: string | null;
        errorMessage?: string;
    };
    if (!response.ok || !data.success) {
        throw new Error(data.errorMessage || `Unable to connect ${typeName}.`);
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
    const resp = await fetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/disconnect`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({ accountId }),
        }
    );
    if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { errorMessage?: string };
        throw new Error(body.errorMessage || `Unable to disconnect ${typeName}.`);
    }
}

/** Toggles org-wide enablement via `POST /oauth/connected-accounts/:typeCode/org-enabled` (Owner only). */
export async function SetConnectedAccountOrgEnabled(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    typeName: string,
    enabled: boolean
): Promise<boolean> {
    const resp = await fetch(
        `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(typeCode)}/org-enabled`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${conn.Token}`,
            },
            body: JSON.stringify({ enabled }),
        }
    );
    const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        enabledForOrg?: boolean;
        errorMessage?: string;
    };
    if (!resp.ok || !data.success) {
        throw new Error(data.errorMessage || `Failed to update '${typeName}'.`);
    }
    return Boolean(data.enabledForOrg);
}

/** Loaded state snapshot returned by {@link LoadConnectedAccountsDashboardData}. */
export interface LoadedConnectedAccountsDashboardData {
    AccountTypes: ConnectedAccountTypeCatalogItem[];
    ConnectedAccounts: MJUserConnectedAccountEntity[];
    AccountBindings: MJUserConnectedAccountBindingEntity[];
    AgentTargets: ConnectedAccountBindingTargetOption[];
    ApplicationTargets: ConnectedAccountBindingTargetOption[];
}

/** Batch-loads connected account types, user's own accounts/bindings, targets, and live server readiness. */
export async function LoadConnectedAccountsDashboardData(
    md: IMetadataProvider
): Promise<LoadedConnectedAccountsDashboardData> {
    const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
    const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
    const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
    const applicationsEntityId = md.EntityByName('MJ: Applications')?.ID ?? null;
    const rv = RunView.FromMetadataProvider(md);

    const [typesRes, accountsRes, bindingsRes, agentsRes, appsRes] = await rv.RunViews([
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
    const targets = BuildBindingTargetOptions({
        Agents: agents,
        Applications: apps,
        AiAgentsEntityId: aiAgentsEntityId,
        ApplicationsEntityId: applicationsEntityId,
        CurrentUserId: currentUserId,
    });

    const conn = ResolveConnectedAccountsApiConnection(md);
    const availabilityMap = conn
        ? await FetchConnectedAccountProviders(conn)
        : new UUIDMap<RawConnectedAccountProviderAvailability>();
    return {
        AccountTypes: MergeConnectedAccountTypeCatalog(typeEntities, availabilityMap),
        ConnectedAccounts: connectedAccounts,
        AccountBindings: accountBindings,
        AgentTargets: targets.AgentTargets,
        ApplicationTargets: targets.ApplicationTargets,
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
