import { Injectable } from '@angular/core';
import type { RequestBindingCommand } from '@memberjunction/ai-core-plus';
import {
    ApplyOptInInboxChannelOrgSettings,
    ParseStrictBindingAllowedScopes,
    ValidateAllowedScopes,
    type BindingChangeOperation,
    type BindingRequestAccountInfo,
    type BindingRequestCardModel,
    type BindingRequestProviderInfo,
    type BindingTargetDescriptor,
    type ConnectedAccountDescriptor,
    type ConnectedAccountScopeItem,
    type InboxAccountLite,
    type InboxChannelTypeLite,
    type PostConnectBindingsSubmission,
    type TargetBindingState,
    type BatchCommitResult,
} from '@memberjunction/connected-accounts-core';
import {
    ResolveMJAPIURL,
    RunView,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    ValidateConnectedAccountIconClass,
    ValidateConnectedAccountLogoUrl,
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountScopeOption,
    type ConnectedAccountTypeCategory,
    type ConnectedAccountTypeStatus,
    type MJAIAgentEntity,
    type MJApplicationEntity,
    type MJInboxAccountEntity,
    type MJInboxChannelTypeEntity,
    type MJUserConnectedAccountBindingEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IndexByUUID,
    NormalizeUUID,
    SafeJSONParse,
    TrimTrailingSlashes,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';

/** Standard OAuth consent popup window width in CSS pixels. */
const OAUTH_POPUP_WIDTH_PX = 600; // Matches standard Microsoft/Google OAuth consent popup width
/** Standard OAuth consent popup window height in CSS pixels. */
const OAUTH_POPUP_HEIGHT_PX = 720; // Matches standard OAuth consent popup height
/** Fallback viewport width when `window.screen.width` is unavailable. */
const FALLBACK_VIEWPORT_WIDTH_PX = 1280; // Default desktop screen width for centering popup
/** Fallback viewport height when `window.screen.height` is unavailable. */
const FALLBACK_VIEWPORT_HEIGHT_PX = 800; // Default desktop screen height for centering popup
/** Polling interval (ms) to detect manual dismissal of the OAuth consent popup. */
const OAUTH_POPUP_POLL_MS = 400; // Balanced UI responsiveness without busy-looping
/** Maximum permitted character length for a server `/start-redirect` launch URL. */
const MAX_LAUNCH_URL_LENGTH = 8192; // Guards against oversized redirect URLs
/** Maximum permitted character length for a provider HTTPS authorize URL. */
const MAX_AUTHORIZE_URL_LENGTH = 4096; // Guards against oversized OAuth authorize URLs

/** Resolved REST connection parameters for `/oauth/connected-accounts/*`. */
export interface ConnectedAccountsApiConnection {
    BaseUrl: string;
    Token: string;
}

/** Result returned by {@link ConnectedAccountsClientService.RunOAuthPopupFlow}. */
export interface ConnectedAccountOAuthPopupResult {
    Success: boolean;
    Cancelled?: boolean;
    ConnectedAccountId?: string | null;
    ExternalEmail?: string | null;
    ErrorMessage?: string;
}

/** Catalog item for one connected account type used by `<mj-connect-account-dialog>`. */
export interface ConnectDialogAccountTypeItem {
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
    PolicyAllowed?: boolean;
    PolicyBlockedReason?: string | null;
    Configured: boolean;
    Available: boolean;
    FieldSchema: ConnectedAccountFieldSchema | null;
    DefaultScopes?: readonly string[];
    AvailableScopes: readonly ConnectedAccountScopeOption[];
    Status: ConnectedAccountTypeStatus;
}

/** Bindable AI Agent or Application target descriptor for `<mj-connect-account-dialog>`. */
export interface ConnectDialogTargetOption {
    EntityName: 'MJ: AI Agents' | 'MJ: Applications';
    EntityID: string;
    RecordID: string;
    Name: string;
    Subtitle: string | null;
    IconClass: string;
    IsPersonal?: boolean;
    OwnerUserID?: string | null;
}

/** Complete catalog loaded by {@link ConnectedAccountsClientService.LoadConnectDialogCatalog}. */
export interface ConnectDialogCatalogData {
    AccountTypes: ConnectDialogAccountTypeItem[];
    ConnectedAccounts: MJUserConnectedAccountEntity[];
    AccountBindings: MJUserConnectedAccountBindingEntity[];
    AgentTargets: ConnectDialogTargetOption[];
    ApplicationTargets: ConnectDialogTargetOption[];
    InboxChannelTypes: InboxChannelTypeLite[];
    InboxAccounts: InboxAccountLite[];
}

/** Result returned by {@link ConnectedAccountsClientService.SavePostConnectBindings}. */
export interface SavePostConnectBindingsResult {
    Success: boolean;
    EnabledInboxAccountIds: string[];
    EnabledChannelNames: string[];
    UpdatedAgentBindingCount: number;
    UpdatedAppBindingCount: number;
    ErrorMessage?: string | null;
}

/** Result returned by {@link ConnectedAccountsClientService.SaveBinding}. */
export interface SaveConnectedAccountBindingResult {
    Success: boolean;
    BindingId?: string | null;
    ErrorMessage?: string;
}

/** Result returned by {@link ConnectedAccountsClientService.LoadDrawerData}. */
export interface ConnectedAccountsDrawerData {
    Account: ConnectedAccountDescriptor | null;
    Agents: BindingTargetDescriptor[];
    Applications: BindingTargetDescriptor[];
    Bindings: TargetBindingState[];
}

interface ProviderAvailabilityDto {
    typeId?: string;
    code?: string;
    enabledForOrg?: boolean;
    policyAllowed?: boolean;
    policyBlockedReason?: string | null;
    configured?: boolean;
    available?: boolean;
    iconClass?: string | null;
    logoUrl?: string | null;
    fieldSchema?: ConnectedAccountFieldSchema | null;
    defaultScopes?: string | null;
    availableScopes?: ConnectedAccountScopeOption[];
}

interface OAuthStartResponseDto {
    launchUrl?: string;
    authorizeUrl?: string;
    errorMessage?: string;
    error?: string;
}

interface OAuthCompleteResponseDto {
    success?: boolean;
    connectedAccountId?: string | null;
    externalEmail?: string | null;
    errorMessage?: string;
    error?: string;
}

interface OAuthPopupPostMessageDto {
    type?: string;
    typeCode?: string;
    slug?: string;
    status?: 'pending_completion' | 'connected' | 'error';
    code?: string | null;
    state?: string | null;
    error?: string | null;
}

function parseScopesFromOAuthConfig(raw: string | null | undefined): ConnectedAccountScopeItem[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    try {
        const root: unknown = JSON.parse(raw);
        let parsed: unknown = root;
        if (root && typeof root === 'object' && !Array.isArray(root)) {
            const obj = root as Record<string, unknown>;
            parsed = obj['availableScopes'] ?? obj['scopes'] ?? obj['defaultScopes'] ?? [];
        }
        if (typeof parsed === 'string') {
            parsed = parsed.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
        }
        if (!Array.isArray(parsed)) {
            return [];
        }
        const items: ConnectedAccountScopeItem[] = [];
        for (const entry of parsed) {
            if (typeof entry === 'string' && entry.trim()) {
                items.push({ Scope: entry.trim(), Label: entry.trim() });
            } else if (entry && typeof entry === 'object') {
                const obj = entry as Record<string, unknown>;
                const scope = String(obj['scope'] ?? obj['Scope'] ?? '').trim();
                if (!scope) {
                    continue;
                }
                const label = String(obj['label'] ?? obj['Label'] ?? scope).trim() || scope;
                const desc = obj['description'] ?? obj['Description'];
                items.push({
                    Scope: scope,
                    Label: label,
                    Description: typeof desc === 'string' ? desc : null,
                });
            }
        }
        return items;
    } catch {
        return [];
    }
}

function parseGrantedScopes(raw: string | null | undefined): string[] | null {
    if (!raw || !raw.trim()) {
        return null;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const arr: unknown = JSON.parse(trimmed);
            if (Array.isArray(arr)) {
                return arr.filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
            }
        } catch {
            return null;
        }
    }
    return trimmed
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

function parseOriginSafe(url: string): string | null {
    try {
        const base = typeof window !== 'undefined' ? window.location.href : undefined;
        const parsed = new URL(url, base);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function validateOAuthTargetUrl(
    launchUrl: string | undefined,
    authorizeUrl: string | undefined,
    expectedOrigin: string,
    typeCode: string
): string | null {
    const cleanLaunch = (launchUrl ?? '').trim();
    if (cleanLaunch && cleanLaunch.length <= MAX_LAUNCH_URL_LENGTH) {
        try {
            const parsed = new URL(cleanLaunch);
            const expectedPath = `/oauth/connected-accounts/${encodeURIComponent(typeCode.toLowerCase())}/start-redirect`;
            if (
                (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
                !parsed.username &&
                !parsed.password &&
                parsed.origin === expectedOrigin &&
                parsed.pathname.toLowerCase().endsWith(expectedPath)
            ) {
                return parsed.toString();
            }
        } catch {
            // Fall through to authorizeUrl validation
        }
    }
    const cleanAuth = (authorizeUrl ?? '').trim();
    if (cleanAuth && cleanAuth.length <= MAX_AUTHORIZE_URL_LENGTH) {
        try {
            const parsed = new URL(cleanAuth);
            if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
                return parsed.toString();
            }
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * Provider-scoped L2 service powering `<mj-binding-request-card>`, `<mj-binding-request-dialog>`,
 * and `<mj-binding-request-drawer>` across Chat, Unified Inbox, Dashboards, and OpenApps.
 *
 * Every data operation accepts an explicit `IMetadataProvider` (from `BaseAngularComponent.ProviderToUse`)
 * so multi-provider apps never leak reads or saves onto the global provider.
 */
@Injectable({ providedIn: 'root' })
export class ConnectedAccountsClientService {
    /** Extracts MJAPI REST base URL and bearer token from a `GraphQLDataProvider`. */
    public ResolveApiConnection(provider: IMetadataProvider): ConnectedAccountsApiConnection | null {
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

    /** Returns true when `provider.CurrentUser` holds an Administrator or Owner role. */
    public IsCurrentUserOrgAdmin(provider: IMetadataProvider | null | undefined): boolean {
        const user = provider?.CurrentUser;
        if (!user) {
            return false;
        }
        if (user.IsOwner) {
            return true;
        }
        return (user.UserRoles ?? []).some((r) => {
            const name = (r.Role ?? '').trim().toLowerCase();
            return name === 'administrator' || name === 'owner' || name === 'system administrator';
        });
    }

    /**
     * Hydrates a live {@link BindingRequestCardModel} for a {@link RequestBindingCommand}
     * by querying connected account types, user accounts, bindings, and provider org-enablement
     * through `provider`.
     */
    public async LoadBindingRequestHydration(
        provider: IMetadataProvider | null | undefined,
        command: RequestBindingCommand
    ): Promise<BindingRequestCardModel> {
        if (!provider) {
            throw new Error('Metadata provider unavailable for live hydration.');
        }
        const userId = provider.CurrentUser?.ID ?? '';
        const rv = RunView.FromMetadataProvider(provider);
        const providerNeedle = command.provider.trim().toLowerCase();

        const [typesRes, accountsRes, bindingsRes] = await rv.RunViews([
            {
                EntityName: 'MJ: User Connected Account Types',
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: User Connected Accounts',
                ExtraFilter: userId ? `UserID='${EscapeSQLString(userId)}'` : '1=0',
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: User Connected Account Bindings',
                ExtraFilter: userId ? `UserID='${EscapeSQLString(userId)}'` : '1=0',
                ResultType: 'simple',
            },
        ]);

        const types = (typesRes?.Success ? typesRes.Results : []) as MJUserConnectedAccountTypeEntity[];
        const accounts = (accountsRes?.Success ? accountsRes.Results : []) as MJUserConnectedAccountEntity[];
        const bindings = (bindingsRes?.Success ? bindingsRes.Results : []) as MJUserConnectedAccountBindingEntity[];

        const matchedType =
            types.find((t) => (t.Code ?? '').trim().toLowerCase() === providerNeedle) ??
            types.find((t) => (t.Name ?? '').trim().toLowerCase() === providerNeedle) ??
            types.find((t) => (t.Name ?? '').trim().toLowerCase().includes(providerNeedle)) ??
            null;

        const serverAvailability = await this.fetchProviderAvailability(provider, matchedType?.Code ?? command.provider);

        const availableScopes = this.resolveProviderScopes(matchedType, serverAvailability, command.requiredScopes);
        const isEnabledForOrg =
            serverAvailability?.enabledForOrg !== undefined
                ? Boolean(serverAvailability.enabledForOrg)
                : matchedType
                  ? Boolean(matchedType.IsEnabledForOrg) && matchedType.Status === 'Active'
                  : true;

        const providerInfo: BindingRequestProviderInfo = {
            AccountTypeId: matchedType?.ID ?? serverAvailability?.typeId ?? null,
            ProviderCode: matchedType?.Code ?? command.provider,
            ProviderName: matchedType?.Name ?? command.provider,
            IconClass: matchedType?.IconClass ?? null,
            LogoUrl: matchedType?.LogoURL ?? null,
            IsEnabledForOrg: isEnabledForOrg,
            AvailableScopes: availableScopes,
        };

        const matchedAccountRow = this.selectBestAccount(accounts, matchedType?.ID ?? null, command.connectedAccountId);
        const existingAccount: BindingRequestAccountInfo | null = matchedAccountRow
            ? {
                  AccountId: matchedAccountRow.ID,
                  AccountTypeId: matchedAccountRow.TypeID,
                  ProviderName: providerInfo.ProviderName,
                  ProviderCode: providerInfo.ProviderCode,
                  Label: matchedAccountRow.Label ?? null,
                  IdentitySummary:
                      matchedAccountRow.ExternalEmail ||
                      matchedAccountRow.DisplayName ||
                      matchedAccountRow.Label ||
                      providerInfo.ProviderName,
                  Status: matchedAccountRow.Status ?? 'Connected',
                  IconClass: providerInfo.IconClass,
                  LogoUrl: providerInfo.LogoUrl,
                  AvailableScopes: availableScopes,
                  GrantedScopes: parseGrantedScopes(matchedAccountRow.GrantedScopes),
                  LastError: matchedAccountRow.LastError ?? null,
              }
            : null;

        const principalKind: 'agent' | 'application' =
            command.principalType === 'application' ? 'application' : 'agent';
        const principalId = command.principalId ?? '';
        const principalName = command.principalName || (principalKind === 'agent' ? 'AI Agent' : 'Application');

        const targetEntityId =
            provider.EntityByName(principalKind === 'application' ? 'MJ: Applications' : 'MJ: AI Agents')?.ID ?? null;

        const existingBindingRow =
            existingAccount && principalId
                ? bindings.find(
                      (b) =>
                          UUIDsEqual(b.UserConnectedAccountID, existingAccount.AccountId) &&
                          UUIDsEqual(b.TargetRecordID, principalId) &&
                          (!targetEntityId || UUIDsEqual(b.TargetEntityID, targetEntityId))
                  ) ?? null
                : null;

        let existingBinding: TargetBindingState | null = null;
        if (existingBindingRow) {
            const parsedScopes = ParseStrictBindingAllowedScopes(existingBindingRow.AllowedScopesJSON);
            existingBinding = {
                AccountId: existingBindingRow.UserConnectedAccountID,
                TargetId: principalId,
                Kind: principalKind,
                BindingId: existingBindingRow.ID,
                IsBound: true,
                IsEnabled: Boolean(existingBindingRow.IsEnabled),
                AllowedScopes: parsedScopes.Valid ? parsedScopes.Scopes : [],
                HasInvalidScopes: !parsedScopes.Valid,
            };
        }

        return {
            Principal: {
                Id: principalId || 'current-agent',
                Kind: principalKind,
                Name: principalName,
                Subtitle: principalKind === 'agent' ? 'AI Agent' : 'Application',
            },
            Provider: providerInfo,
            ExistingAccount: existingAccount,
            ExistingBinding: existingBinding,
            RequestedScopes: [...(command.requiredScopes ?? [])],
            Reason: command.reason ?? null,
            CurrentUserIsOrgAdmin: this.IsCurrentUserOrgAdmin(provider),
            CrossPrincipalWarning: command.isCrossPrincipalRequest
                ? { RequestingAgentName: command.requestingAgentName || 'Another Agent' }
                : null,
            ContinueLabel: command.onSuccessPrompt ? `Continue with ${principalName}` : null,
            FallbackTitle: command.label,
        };
    }

    /** Creates or updates a single `MJ: User Connected Account Bindings` row via `BaseEntity.Save()`. */
    public async SaveBinding(
        provider: IMetadataProvider,
        args: {
            AccountId: string;
            PrincipalId: string;
            PrincipalKind: 'agent' | 'application';
            AllowedScopes: readonly string[];
            IsEnabled?: boolean;
        }
    ): Promise<SaveConnectedAccountBindingResult> {
        const validation = ValidateAllowedScopes(args.AllowedScopes);
        if (!validation.Valid) {
            return { Success: false, ErrorMessage: validation.ErrorMessage || 'Invalid scope selection.' };
        }
        const currentUser = provider.CurrentUser;
        if (!currentUser) {
            return { Success: false, ErrorMessage: 'Current user session unavailable.' };
        }
        const targetEntityName = args.PrincipalKind === 'application' ? 'MJ: Applications' : 'MJ: AI Agents';
        const targetEntityInfo = provider.EntityByName(targetEntityName);
        if (!targetEntityInfo) {
            return { Success: false, ErrorMessage: `Entity metadata "${targetEntityName}" not found.` };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<MJUserConnectedAccountBindingEntity>({
            EntityName: 'MJ: User Connected Account Bindings',
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(args.AccountId)}' AND UserID='${EscapeSQLString(currentUser.ID)}' AND TargetEntityID='${EscapeSQLString(targetEntityInfo.ID)}' AND TargetRecordID='${EscapeSQLString(args.PrincipalId)}'`,
            ResultType: 'entity_object',
        });
        if (!existingRes.Success) {
            return {
                Success: false,
                ErrorMessage: existingRes.ErrorMessage || 'Failed to inspect existing bindings.',
            };
        }

        let entity = existingRes.Results[0];
        if (!entity) {
            entity = await provider.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                'MJ: User Connected Account Bindings',
                currentUser
            );
            entity.UserConnectedAccountID = args.AccountId;
            entity.UserID = currentUser.ID;
            entity.TargetEntityID = targetEntityInfo.ID;
            entity.TargetRecordID = args.PrincipalId;
        }
        entity.IsEnabled = args.IsEnabled === false ? false : true;
        entity.AllowedScopesJSON = JSON.stringify([...args.AllowedScopes]);

        const saved = await entity.Save();
        if (!saved) {
            return {
                Success: false,
                ErrorMessage: entity.LatestResult?.CompleteMessage ?? 'Failed to save binding.',
            };
        }
        return { Success: true, BindingId: entity.ID };
    }

    /** Calls `POST /oauth/connected-accounts/:typeCode/org-enabled` to enable a provider for the org. */
    public async EnableProviderForOrg(
        provider: IMetadataProvider,
        providerCode: string
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const conn = this.ResolveApiConnection(provider);
        if (!conn) {
            return { Success: false, ErrorMessage: 'API connection unavailable.' };
        }
        try {
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(providerCode)}/org-enabled`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        Authorization: `Bearer ${conn.Token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: JSON.stringify({ isEnabled: true }),
                }
            );
            if (!resp.ok) {
                const body = (await resp.json().catch(() => null)) as { errorMessage?: string; error?: string } | null;
                return {
                    Success: false,
                    ErrorMessage: body?.errorMessage || body?.error || `Failed to enable provider (${resp.status}).`,
                };
            }
            return { Success: true };
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : 'Unable to enable provider.',
            };
        }
    }

    /**
     * Batch-loads everything `<mj-connect-account-dialog>` needs in one round-trip:
     * org-enabled connector types, user's connected accounts, bindings, AI Agents, Applications,
     * and (when Inbox is installed) active `MJ: Inbox Channel Types` + caller's `MJ: Inbox Accounts`.
     */
    public async LoadConnectDialogCatalog(
        provider: IMetadataProvider
    ): Promise<ConnectDialogCatalogData> {
        const userId = provider.CurrentUser?.ID?.trim() ?? '';
        const ownerFilter = userId ? `UserID='${EscapeSQLString(userId)}'` : '1=0';
        const inboxOwnerFilter = userId ? `OwnerUserID='${EscapeSQLString(userId)}'` : '1=0';
        const hasInboxChannels = Boolean(provider.EntityByName('MJ: Inbox Channel Types'));
        const hasInboxAccounts = Boolean(provider.EntityByName('MJ: Inbox Accounts'));
        const aiAgentsEntityId = provider.EntityByName('MJ: AI Agents')?.ID ?? '';
        const appsEntityId = provider.EntityByName('MJ: Applications')?.ID ?? '';

        const queries: RunViewParams[] = [
            {
                EntityName: 'MJ: User Connected Account Types',
                ExtraFilter: `Status='Active'`,
                OrderBy: 'Category ASC, Name ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: User Connected Accounts',
                ExtraFilter: ownerFilter,
                OrderBy: 'Type ASC, Label ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: User Connected Account Bindings',
                ExtraFilter: ownerFilter,
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `Status='Active'`,
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name', 'Description', 'OwnerUserID', 'IconClass'],
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Applications',
                OrderBy: 'Name ASC',
                Fields: ['ID', 'Name', 'Description', 'Icon'],
                ResultType: 'simple',
            },
        ];
        const inboxChannelIdx = hasInboxChannels ? queries.length : -1;
        if (hasInboxChannels) {
            queries.push({
                EntityName: 'MJ: Inbox Channel Types',
                ExtraFilter: 'IsActive = 1',
                OrderBy: 'DisplayName ASC',
                Fields: ['ID', 'Name', 'DisplayName', 'DriverClass', 'Description', 'Icon', 'UserConnectedAccountTypeID', 'IsActive'],
                ResultType: 'simple',
            });
        }
        const inboxAcctIdx = hasInboxAccounts ? queries.length : -1;
        if (hasInboxAccounts) {
            queries.push({
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: inboxOwnerFilter,
                Fields: ['ID', 'ChannelTypeID', 'UserConnectedAccountID', 'DisplayLabel', 'AddressOrHandle', 'IsActive'],
                ResultType: 'simple',
            });
        }

        const rv = RunView.FromMetadataProvider(provider);
        const [viewResults, availabilityResult] = await Promise.all([
            rv.RunViews(queries),
            this.fetchAllProviderAvailability(provider),
        ]);
        const availabilityMap = availabilityResult.Providers;

        const typeRows = (viewResults[0]?.Success ? viewResults[0].Results : []) as MJUserConnectedAccountTypeEntity[];
        const connectedAccounts = (viewResults[1]?.Success ? viewResults[1].Results : []) as MJUserConnectedAccountEntity[];
        const accountBindings = (viewResults[2]?.Success ? viewResults[2].Results : []) as MJUserConnectedAccountBindingEntity[];
        const agentRows = (viewResults[3]?.Success ? viewResults[3].Results : []) as Array<Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'OwnerUserID' | 'IconClass'>>;
        const appRows = (viewResults[4]?.Success ? viewResults[4].Results : []) as Array<Pick<MJApplicationEntity, 'ID' | 'Name' | 'Description' | 'Icon'>>;
        const inboxChannelRows =
            inboxChannelIdx >= 0 && viewResults[inboxChannelIdx]?.Success
                ? (viewResults[inboxChannelIdx]!.Results as Array<Pick<MJInboxChannelTypeEntity, 'ID' | 'Name' | 'DisplayName' | 'DriverClass' | 'Description' | 'Icon' | 'UserConnectedAccountTypeID' | 'IsActive'>>)
                : [];
        const inboxAccountRows =
            inboxAcctIdx >= 0 && viewResults[inboxAcctIdx]?.Success
                ? (viewResults[inboxAcctIdx]!.Results as Array<Pick<MJInboxAccountEntity, 'ID' | 'ChannelTypeID' | 'UserConnectedAccountID' | 'DisplayLabel' | 'AddressOrHandle' | 'IsActive'>>)
                : [];

        const accountTypes = typeRows.map((entity) =>
            this.mapTypeEntityToCatalogItem(entity, availabilityMap.Get(entity.ID) ?? null)
        );
        const agentTargets: ConnectDialogTargetOption[] = agentRows.map((a) => ({
            EntityName: 'MJ: AI Agents',
            EntityID: aiAgentsEntityId,
            RecordID: a.ID,
            Name: a.Name || 'AI Agent',
            Subtitle: a.Description?.trim() || (a.OwnerUserID ? 'Personal agent' : 'Shared agent'),
            IconClass: sanitizeSafeIconClass(a.IconClass, 'fa-solid fa-robot'),
            IsPersonal: Boolean(a.OwnerUserID && userId && UUIDsEqual(a.OwnerUserID, userId)),
            OwnerUserID: a.OwnerUserID ?? null,
        }));
        const applicationTargets: ConnectDialogTargetOption[] = appRows.map((app) => ({
            EntityName: 'MJ: Applications',
            EntityID: appsEntityId,
            RecordID: app.ID,
            Name: app.Name,
            Subtitle: app.Description?.trim() || null,
            IconClass: sanitizeSafeIconClass(app.Icon, 'fa-solid fa-layer-group'),
        }));

        const rawInboxChannelTypes: InboxChannelTypeLite[] = inboxChannelRows.map((ct) => ({
            ID: ct.ID,
            Name: ct.Name,
            DisplayName: ct.DisplayName || ct.Name,
            DriverClass: ct.DriverClass,
            Description: ct.Description ?? null,
            Icon: ct.Icon ?? null,
            UserConnectedAccountTypeID: ct.UserConnectedAccountTypeID ?? null,
            IsActive: Boolean(ct.IsActive),
        }));
        const effectiveInboxChannelTypes = ApplyOptInInboxChannelOrgSettings(
            rawInboxChannelTypes,
            availabilityResult.InboxChannelOrgEnabled,
        );

        return {
            AccountTypes: accountTypes,
            ConnectedAccounts: connectedAccounts,
            AccountBindings: accountBindings,
            AgentTargets: agentTargets,
            ApplicationTargets: applicationTargets,
            InboxChannelTypes: effectiveInboxChannelTypes,
            InboxAccounts: inboxAccountRows.map((acc) => ({
                ID: acc.ID,
                ChannelTypeID: acc.ChannelTypeID,
                UserConnectedAccountID: acc.UserConnectedAccountID ?? null,
                DisplayLabel: acc.DisplayLabel,
                AddressOrHandle: acc.AddressOrHandle ?? null,
                IsActive: Boolean(acc.IsActive),
            })),
        };
    }

    /** Submits API key / PAT credentials via `POST /oauth/connected-accounts/:typeCode/connect-secret`. */
    public async SubmitSecretConnection(
        provider: IMetadataProvider,
        args: {
            ProviderCode: string;
            ProviderName: string;
            Fields: Record<string, string>;
            Label?: string | null;
            AccountId?: string | null;
        }
    ): Promise<ConnectedAccountOAuthPopupResult> {
        const conn = this.ResolveApiConnection(provider);
        if (!conn) {
            return { Success: false, ErrorMessage: 'API connection is unavailable.' };
        }
        try {
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(args.ProviderCode)}/connect-secret`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        Authorization: `Bearer ${conn.Token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: JSON.stringify({
                        fields: args.Fields,
                        label: args.Label?.trim() || null,
                        accountId: args.AccountId ?? null,
                    }),
                }
            );
            const data = (await resp.json().catch(() => null)) as OAuthCompleteResponseDto | null;
            if (!resp.ok || data?.success !== true) {
                return {
                    Success: false,
                    ErrorMessage:
                        data?.errorMessage ||
                        data?.error ||
                        `Unable to connect ${args.ProviderName} (${resp.status}).`,
                };
            }
            return {
                Success: true,
                ConnectedAccountId: data.connectedAccountId ?? null,
                ExternalEmail: data.externalEmail ?? null,
            };
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : `Unable to connect ${args.ProviderName}.`,
            };
        }
    }

    /**
     * Persists post-connect selections from Step 3 of `<mj-connect-account-dialog>`:
     * 1. Creates or enables/disables `MJ: Inbox Accounts` records for checked/unchecked Unified Inbox channels.
     * 2. Creates or removes `MJ: User Connected Account Bindings` for toggled Applications and AI Agents.
     * Checks every `Save()` / `Delete()` return value and reports clear errors on failure.
     */
    public async SavePostConnectBindings(
        provider: IMetadataProvider,
        account: MJUserConnectedAccountEntity,
        submission: PostConnectBindingsSubmission,
        existingBindings: readonly MJUserConnectedAccountBindingEntity[]
    ): Promise<SavePostConnectBindingsResult> {
        const currentUser = provider.CurrentUser;
        if (!currentUser?.ID) {
            return {
                Success: false,
                EnabledInboxAccountIds: [],
                EnabledChannelNames: [],
                UpdatedAgentBindingCount: 0,
                UpdatedAppBindingCount: 0,
                ErrorMessage: 'Current user session unavailable.',
            };
        }

        const inboxOutcome = await this.persistInboxChannelSelections(
            provider,
            currentUser,
            account,
            submission
        );
        if (inboxOutcome.ErrorMessage) {
            return {
                Success: false,
                EnabledInboxAccountIds: inboxOutcome.EnabledInboxAccountIds,
                EnabledChannelNames: inboxOutcome.EnabledChannelNames,
                UpdatedAgentBindingCount: 0,
                UpdatedAppBindingCount: 0,
                ErrorMessage: inboxOutcome.ErrorMessage,
            };
        }

        const appResult = await this.syncTargetBindingsForEntity(
            provider,
            currentUser,
            account.ID,
            'MJ: Applications',
            submission.SelectedApplicationIds,
            existingBindings
        );
        if (appResult.ErrorMessage) {
            return {
                Success: false,
                EnabledInboxAccountIds: inboxOutcome.EnabledInboxAccountIds,
                EnabledChannelNames: inboxOutcome.EnabledChannelNames,
                UpdatedAgentBindingCount: 0,
                UpdatedAppBindingCount: appResult.ChangedCount,
                ErrorMessage: appResult.ErrorMessage,
            };
        }

        const agentResult = await this.syncTargetBindingsForEntity(
            provider,
            currentUser,
            account.ID,
            'MJ: AI Agents',
            submission.SelectedAgentIds,
            existingBindings
        );
        return {
            Success: !agentResult.ErrorMessage,
            EnabledInboxAccountIds: inboxOutcome.EnabledInboxAccountIds,
            EnabledChannelNames: inboxOutcome.EnabledChannelNames,
            UpdatedAgentBindingCount: agentResult.ChangedCount,
            UpdatedAppBindingCount: appResult.ChangedCount,
            ErrorMessage: agentResult.ErrorMessage,
        };
    }

    /**
     * Runs the hardened synchronous PKCE popup OAuth flow:
     * 1. Opens `about:blank` synchronously inside the user's click event
     * 2. Calls `POST /oauth/connected-accounts/:typeCode/start`
     * 3. Validates `launchUrl` origin + `/start-redirect` path (or HTTPS `authorizeUrl`)
     * 4. Listens for strict `event.origin === expectedOrigin && event.source === popup` `postMessage`
     * 5. Exchanges code/state via authenticated `POST /oauth/connected-accounts/:typeCode/complete`
     */
    public async RunOAuthPopupFlow(
        provider: IMetadataProvider,
        args: {
            ProviderCode: string;
            AccountId?: string | null;
            Scopes?: string | null;
            RequestedScopes?: readonly string[];
            Label?: string | null;
        }
    ): Promise<ConnectedAccountOAuthPopupResult> {
        const conn = this.ResolveApiConnection(provider);
        if (!conn || typeof window === 'undefined') {
            return { Success: false, ErrorMessage: 'OAuth popup flow requires an active browser API session.' };
        }
        const expectedOrigin = parseOriginSafe(conn.BaseUrl);
        if (!expectedOrigin) {
            return { Success: false, ErrorMessage: 'Invalid MJAPI origin configuration.' };
        }

        const screenW = window.screen?.width || FALLBACK_VIEWPORT_WIDTH_PX;
        const screenH = window.screen?.height || FALLBACK_VIEWPORT_HEIGHT_PX;
        const left = Math.max(0, Math.round((screenW - OAUTH_POPUP_WIDTH_PX) / 2));
        const top = Math.max(0, Math.round((screenH - OAUTH_POPUP_HEIGHT_PX) / 2));
        const popup = window.open(
            'about:blank',
            'mj-oauth-consent',
            `width=${OAUTH_POPUP_WIDTH_PX},height=${OAUTH_POPUP_HEIGHT_PX},left=${left},top=${top},resizable=yes,scrollbars=yes`
        );
        if (!popup) {
            return {
                Success: false,
                ErrorMessage: 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.',
            };
        }

        try {
            const scopesString =
                args.Scopes?.trim() ||
                (args.RequestedScopes && args.RequestedScopes.length > 0
                    ? args.RequestedScopes.join(' ')
                    : null);
            const startResp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(args.ProviderCode)}/start`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        Authorization: `Bearer ${conn.Token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: JSON.stringify({
                        origin: window.location.origin,
                        accountId: args.AccountId ?? null,
                        label: args.Label ?? null,
                        ...(scopesString ? { scopes: scopesString } : {}),
                        ...(args.RequestedScopes && args.RequestedScopes.length > 0
                            ? { requestedScopes: [...args.RequestedScopes] }
                            : {}),
                    }),
                }
            );
            const startBody = (await startResp.json().catch(() => null)) as OAuthStartResponseDto | null;
            if (!startResp.ok || !startBody) {
                popup.close();
                return {
                    Success: false,
                    ErrorMessage:
                        startBody?.errorMessage ||
                        startBody?.error ||
                        `Unable to start OAuth authorization (${startResp.status}).`,
                };
            }

            const targetUrl = validateOAuthTargetUrl(
                startBody.launchUrl,
                startBody.authorizeUrl,
                expectedOrigin,
                args.ProviderCode
            );
            if (!targetUrl) {
                popup.close();
                return { Success: false, ErrorMessage: 'Received an untrusted OAuth launch URL.' };
            }

            return await this.awaitPopupCompletion({
                Popup: popup,
                TargetUrl: targetUrl,
                ExpectedOrigin: expectedOrigin,
                Conn: conn,
                ProviderCode: args.ProviderCode,
            });
        } catch (err) {
            try {
                popup.close();
            } catch {
                // ignore
            }
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : 'OAuth flow failed unexpectedly.',
            };
        }
    }

    /** Loads agents, applications, account descriptor, and bindings for `<mj-binding-request-drawer>`. */
    public async LoadDrawerData(
        provider: IMetadataProvider,
        accountId: string
    ): Promise<ConnectedAccountsDrawerData> {
        const userId = provider.CurrentUser?.ID ?? '';
        const rv = RunView.FromMetadataProvider(provider);
        const [typesRes, acctRes, bindRes, agentsRes, appsRes] = await rv.RunViews([
            { EntityName: 'MJ: User Connected Account Types', ResultType: 'simple' },
            {
                EntityName: 'MJ: User Connected Accounts',
                ExtraFilter: `ID='${EscapeSQLString(accountId)}'`,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: User Connected Account Bindings',
                ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(accountId)}'${userId ? ` AND UserID='${EscapeSQLString(userId)}'` : ''}`,
                ResultType: 'simple',
            },
            { EntityName: 'MJ: AI Agents', ExtraFilter: `Status='Active'`, ResultType: 'simple' },
            { EntityName: 'MJ: Applications', ResultType: 'simple' },
        ]);

        const types = (typesRes?.Success ? typesRes.Results : []) as MJUserConnectedAccountTypeEntity[];
        const accountRow = ((acctRes?.Success ? acctRes.Results : []) as MJUserConnectedAccountEntity[])[0] ?? null;
        const bindingRows = (bindRes?.Success ? bindRes.Results : []) as MJUserConnectedAccountBindingEntity[];
        const agentRows = (agentsRes?.Success ? agentsRes.Results : []) as MJAIAgentEntity[];
        const appRows = (appsRes?.Success ? appsRes.Results : []) as MJApplicationEntity[];

        const typeRow = accountRow
            ? types.find((t) => UUIDsEqual(t.ID, accountRow.TypeID)) ?? null
            : null;
        const availableScopes = parseScopesFromOAuthConfig(typeRow?.OAuthConfigJSON);

        const account: ConnectedAccountDescriptor | null = accountRow
            ? {
                  AccountId: accountRow.ID,
                  AccountTypeId: accountRow.TypeID,
                  ProviderName: typeRow?.Name ?? 'Connected Account',
                  ProviderCode: typeRow?.Code ?? '',
                  Label: accountRow.Label ?? null,
                  IdentitySummary:
                      accountRow.ExternalEmail ||
                      accountRow.DisplayName ||
                      accountRow.Label ||
                      typeRow?.Name ||
                      'Connected Account',
                  Status: accountRow.Status ?? 'Connected',
                  IconClass: typeRow?.IconClass ?? null,
                  LogoUrl: typeRow?.LogoURL ?? null,
                  AvailableScopes: availableScopes,
              }
            : null;

        const agents: BindingTargetDescriptor[] = agentRows.map((a) => ({
            Id: a.ID,
            Kind: 'agent',
            Name: a.Name || 'AI Agent',
            Subtitle: a.Description ?? null,
            IconClass: a.IconClass ?? null,
            IsPersonal: Boolean(a.OwnerUserID),
            OwnerUserId: a.OwnerUserID ?? null,
        }));

        const applications: BindingTargetDescriptor[] = appRows.map((app) => ({
            Id: app.ID,
            Kind: 'application',
            Name: app.Name,
            Subtitle: app.Description ?? null,
            IconClass: app.Icon ?? null,
        }));

        const appsEntityId = provider.EntityByName('MJ: Applications')?.ID ?? null;
        const bindings: TargetBindingState[] = bindingRows.map((b) => {
            const parsed = ParseStrictBindingAllowedScopes(b.AllowedScopesJSON);
            const kind: 'agent' | 'application' =
                appsEntityId && UUIDsEqual(b.TargetEntityID, appsEntityId) ? 'application' : 'agent';
            return {
                AccountId: b.UserConnectedAccountID,
                TargetId: b.TargetRecordID,
                Kind: kind,
                BindingId: b.ID,
                IsBound: true,
                IsEnabled: Boolean(b.IsEnabled),
                AllowedScopes: parsed.Valid ? parsed.Scopes : [],
                HasInvalidScopes: !parsed.Valid,
            };
        });

        return { Account: account, Agents: agents, Applications: applications, Bindings: bindings };
    }

    /** Commits a batch of binding operations from `<mj-binding-request-drawer>` via `BaseEntity`. */
    public async CommitBindingBatch(
        provider: IMetadataProvider,
        operations: readonly BindingChangeOperation[]
    ): Promise<BatchCommitResult> {
        if (operations.length === 0) {
            return { Success: true };
        }
        const currentUser = provider.CurrentUser;
        if (!currentUser) {
            return { Success: false, ErrorMessage: 'Current user session unavailable.' };
        }
        const agentsEntityId = provider.EntityByName('MJ: AI Agents')?.ID ?? null;
        const appsEntityId = provider.EntityByName('MJ: Applications')?.ID ?? null;
        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<MJUserConnectedAccountBindingEntity>({
            EntityName: 'MJ: User Connected Account Bindings',
            ExtraFilter: `UserID='${EscapeSQLString(currentUser.ID)}'`,
            ResultType: 'entity_object',
        });
        const existing = existingRes.Success ? existingRes.Results : [];
        const byId = IndexByUUID(existing, (b) => b.ID);
        const byAccountTarget = new Map<string, MJUserConnectedAccountBindingEntity>();
        for (const b of existing) {
            const compositeKey = `${NormalizeUUID(b.UserConnectedAccountID)}|${NormalizeUUID(b.TargetEntityID)}|${NormalizeUUID(b.TargetRecordID)}`;
            byAccountTarget.set(compositeKey, b);
            const fallbackKey = `${NormalizeUUID(b.UserConnectedAccountID)}||${NormalizeUUID(b.TargetRecordID)}`;
            if (!byAccountTarget.has(fallbackKey)) {
                byAccountTarget.set(fallbackKey, b);
            }
        }

        const committedKeys: string[] = [];
        const updatedBindingIds = new Map<string, string | null>();
        const errors: string[] = [];

        for (const op of operations) {
            try {
                const targetEntityId = op.Kind === 'application' ? appsEntityId : agentsEntityId;
                let entity = op.BindingId ? byId.Get(op.BindingId) : undefined;
                if (!entity) {
                    const compositeKey = targetEntityId
                        ? `${NormalizeUUID(op.AccountId)}|${NormalizeUUID(targetEntityId)}|${NormalizeUUID(op.TargetId)}`
                        : `${NormalizeUUID(op.AccountId)}||${NormalizeUUID(op.TargetId)}`;
                    entity = byAccountTarget.get(compositeKey);
                }

                if (op.Action === 'unbind') {
                    if (entity) {
                        const deleted = await entity.Delete();
                        if (!deleted) {
                            throw new Error(entity.LatestResult?.CompleteMessage ?? 'Failed to delete binding.');
                        }
                    }
                    committedKeys.push(op.Key);
                    updatedBindingIds.set(op.Key, null);
                    continue;
                }

                if (!entity) {
                    if (!targetEntityId) {
                        throw new Error(`Target entity ID unavailable for ${op.Kind}.`);
                    }
                    entity = await provider.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                        'MJ: User Connected Account Bindings',
                        currentUser
                    );
                    entity.UserConnectedAccountID = op.AccountId;
                    entity.UserID = currentUser.ID;
                    entity.TargetEntityID = targetEntityId;
                    entity.TargetRecordID = op.TargetId;
                }
                entity.IsEnabled = op.IsEnabled;
                if (op.ScopesChanged || op.Action === 'bind') {
                    entity.AllowedScopesJSON =
                        op.AllowedScopes === null ? null : JSON.stringify([...op.AllowedScopes]);
                }
                const saved = await entity.Save();
                if (!saved) {
                    throw new Error(entity.LatestResult?.CompleteMessage ?? 'Failed to save binding.');
                }
                committedKeys.push(op.Key);
                updatedBindingIds.set(op.Key, entity.ID);
            } catch (err) {
                errors.push(err instanceof Error ? err.message : String(err));
            }
        }

        return {
            Success: errors.length === 0,
            ErrorMessage: errors.length > 0 ? errors[0] : null,
            CommittedOperationKeys: committedKeys,
            UpdatedBindingIds: updatedBindingIds,
        };
    }

    private async persistInboxChannelSelections(
        provider: IMetadataProvider,
        currentUser: NonNullable<IMetadataProvider['CurrentUser']>,
        account: MJUserConnectedAccountEntity,
        submission: PostConnectBindingsSubmission
    ): Promise<{
        EnabledInboxAccountIds: string[];
        EnabledChannelNames: string[];
        ErrorMessage: string | null;
    }> {
        const enabledIds: string[] = [];
        const enabledNames: string[] = [];
        if (submission.InboxChannelSelections.length === 0 || !provider.EntityByName('MJ: Inbox Accounts')) {
            return { EnabledInboxAccountIds: enabledIds, EnabledChannelNames: enabledNames, ErrorMessage: null };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<MJInboxAccountEntity>({
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: `OwnerUserID='${EscapeSQLString(currentUser.ID)}' AND UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
            ResultType: 'entity_object',
        });
        if (!existingRes.Success) {
            return {
                EnabledInboxAccountIds: enabledIds,
                EnabledChannelNames: enabledNames,
                ErrorMessage: existingRes.ErrorMessage || 'Failed to load existing Inbox accounts.',
            };
        }

        const existingByChannel = new UUIDMap<MJInboxAccountEntity>();
        for (const row of existingRes.Results) {
            existingByChannel.Set(row.ChannelTypeID, row);
        }

        for (const ch of submission.InboxChannelSelections) {
            const existing = existingByChannel.Get(ch.ChannelTypeId);
            if (existing) {
                const needsUpdate = existing.IsActive !== ch.Enabled || (ch.Enabled && existing.HealthStatus !== 'Healthy');
                if (needsUpdate) {
                    existing.IsActive = ch.Enabled;
                    if (ch.Enabled) {
                        existing.HealthStatus = 'Healthy';
                    }
                    const saved = await existing.Save();
                    if (!saved) {
                        return {
                            EnabledInboxAccountIds: enabledIds,
                            EnabledChannelNames: enabledNames,
                            ErrorMessage:
                                existing.LatestResult?.CompleteMessage ||
                                `Failed to update ${ch.DisplayName} Inbox account.`,
                        };
                    }
                }
                if (ch.Enabled) {
                    enabledIds.push(existing.ID);
                    enabledNames.push(ch.DisplayName);
                }
                continue;
            }

            const newAcct = await provider.GetEntityObject<MJInboxAccountEntity>(
                'MJ: Inbox Accounts',
                currentUser
            );
            newAcct.ChannelTypeID = ch.ChannelTypeId;
            newAcct.OwnerUserID = currentUser.ID;
            newAcct.UserConnectedAccountID = account.ID;
            newAcct.AccountScope = 'Personal';
            const baseLabel =
                account.Label?.trim() ||
                account.DisplayName?.trim() ||
                account.ExternalEmail?.trim() ||
                currentUser.Email;
            newAcct.DisplayLabel =
                ch.DriverClass === 'TeamsDelegatedChat'
                    ? `${baseLabel} — Teams`
                    : ch.DriverClass === 'TeamsDelegatedChannels'
                      ? `${baseLabel} — Teams Channels`
                      : ch.DriverClass === 'GoogleChat'
                        ? `${baseLabel} — Google Chat`
                        : baseLabel || `${ch.DisplayName} (${account.ExternalEmail ?? currentUser.Email})`;
            newAcct.AddressOrHandle = account.ExternalEmail?.trim() || currentUser.Email;
            if (ch.DriverClass === 'OutlookGraph') {
                newAcct.SyncPolicyJSON = JSON.stringify({ includedFolders: ['Inbox'] });
            } else if (ch.DriverClass === 'GmailOAuth') {
                newAcct.SyncPolicyJSON = JSON.stringify({ includedFolders: ['INBOX'] });
            } else if (
                ch.DriverClass === 'TeamsDelegatedChannels' ||
                ch.DriverClass === 'Slack'
            ) {
                newAcct.SyncPolicyJSON = JSON.stringify({
                    channelSubscription: {
                        Mode: 'all_except_suppressed',
                        SuppressedChannelIDs: [],
                        SelectedChannelIDs: [],
                        FilterMode: 'all_messages',
                    },
                });
            } else if (ch.DriverClass === 'GoogleChat') {
                // Match server-side opt-in default ('none') so spaces/DMs are never ingested silently before selection.
                newAcct.SyncPolicyJSON = JSON.stringify({
                    channelSubscription: {
                        Mode: 'none',
                        SuppressedChannelIDs: [],
                        SelectedChannelIDs: [],
                        FilterMode: 'all_messages',
                    },
                });
            }
            newAcct.HealthStatus = 'Healthy';
            newAcct.IsActive = ch.Enabled;
            const saved = await newAcct.Save();
            if (!saved) {
                return {
                    EnabledInboxAccountIds: enabledIds,
                    EnabledChannelNames: enabledNames,
                    ErrorMessage:
                        newAcct.LatestResult?.CompleteMessage ||
                        `Failed to create ${ch.DisplayName} Inbox account.`,
                };
            }
            if (ch.Enabled) {
                enabledIds.push(newAcct.ID);
                enabledNames.push(ch.DisplayName);
            }
        }

        return { EnabledInboxAccountIds: enabledIds, EnabledChannelNames: enabledNames, ErrorMessage: null };
    }

    private async syncTargetBindingsForEntity(
        provider: IMetadataProvider,
        currentUser: NonNullable<IMetadataProvider['CurrentUser']>,
        accountId: string,
        targetEntityName: 'MJ: AI Agents' | 'MJ: Applications',
        selectedRecordIds: readonly string[],
        existingBindings: readonly MJUserConnectedAccountBindingEntity[]
    ): Promise<{ ChangedCount: number; ErrorMessage: string | null }> {
        const targetEntityId = provider.EntityByName(targetEntityName)?.ID ?? null;
        if (!targetEntityId) {
            return { ChangedCount: 0, ErrorMessage: null };
        }
        const selectedSet = new UUIDSet(selectedRecordIds);
        const matchingBindings = existingBindings.filter(
            (b) =>
                UUIDsEqual(b.UserConnectedAccountID, accountId) &&
                UUIDsEqual(b.TargetEntityID, targetEntityId)
        );
        const existingByTarget = new UUIDMap<MJUserConnectedAccountBindingEntity>();
        for (const b of matchingBindings) {
            existingByTarget.Set(b.TargetRecordID, b);
        }

        let changedCount = 0;

        for (const recordId of selectedRecordIds) {
            const existing = existingByTarget.Get(recordId);
            if (existing) {
                if (!existing.IsEnabled) {
                    existing.IsEnabled = true;
                    const saved = await existing.Save();
                    if (!saved) {
                        return {
                            ChangedCount: changedCount,
                            ErrorMessage: existing.LatestResult?.CompleteMessage || 'Failed to enable binding.',
                        };
                    }
                    changedCount++;
                }
                continue;
            }
            const created = await provider.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                'MJ: User Connected Account Bindings',
                currentUser
            );
            created.UserConnectedAccountID = accountId;
            created.UserID = currentUser.ID;
            created.TargetEntityID = targetEntityId;
            created.TargetRecordID = recordId;
            created.IsEnabled = true;
            created.AllowedScopesJSON = null;
            const saved = await created.Save();
            if (!saved) {
                return {
                    ChangedCount: changedCount,
                    ErrorMessage: created.LatestResult?.CompleteMessage || 'Failed to create binding.',
                };
            }
            changedCount++;
        }

        for (const existing of matchingBindings) {
            if (!selectedSet.Has(existing.TargetRecordID)) {
                const deleted = await existing.Delete();
                if (!deleted) {
                    return {
                        ChangedCount: changedCount,
                        ErrorMessage: existing.LatestResult?.CompleteMessage || 'Failed to remove binding.',
                    };
                }
                changedCount++;
            }
        }

        return { ChangedCount: changedCount, ErrorMessage: null };
    }

    private async fetchAllProviderAvailability(
        provider: IMetadataProvider
    ): Promise<{
        Providers: UUIDMap<ProviderAvailabilityDto>;
        InboxChannelOrgEnabled: Record<string, boolean>;
    }> {
        const map = new UUIDMap<ProviderAvailabilityDto>();
        const inboxChannelOrgEnabled: Record<string, boolean> = {};
        const conn = this.ResolveApiConnection(provider);
        if (!conn || typeof fetch !== 'function') {
            return { Providers: map, InboxChannelOrgEnabled: inboxChannelOrgEnabled };
        }
        try {
            const resp = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/providers`, {
                method: 'GET',
                credentials: 'include',
                headers: { Authorization: `Bearer ${conn.Token}`, Accept: 'application/json' },
            });
            if (!resp.ok) {
                return { Providers: map, InboxChannelOrgEnabled: inboxChannelOrgEnabled };
            }
            const body = (await resp.json()) as {
                providers?: ProviderAvailabilityDto[];
                inboxChannelOrgEnabled?: Record<string, unknown>;
            } | null;
            for (const item of body?.providers ?? []) {
                if (item.typeId) {
                    map.Set(item.typeId, item);
                }
            }
            if (body?.inboxChannelOrgEnabled && typeof body.inboxChannelOrgEnabled === 'object') {
                for (const [driver, val] of Object.entries(body.inboxChannelOrgEnabled)) {
                    if (typeof val === 'boolean') {
                        inboxChannelOrgEnabled[driver] = val;
                    }
                }
            }
        } catch {
            // Fall back cleanly to entity metadata when availability endpoint is unreachable.
        }
        return { Providers: map, InboxChannelOrgEnabled: inboxChannelOrgEnabled };
    }

    private mapTypeEntityToCatalogItem(
        entity: MJUserConnectedAccountTypeEntity,
        server: ProviderAvailabilityDto | null
    ): ConnectDialogAccountTypeItem {
        const oauthCfg = entity.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(entity.OAuthConfigJSON) ?? null
            : null;
        const fieldSchema =
            server?.fieldSchema ??
            (entity.FieldSchemaJSON
                ? SafeJSONParse<ConnectedAccountFieldSchema>(entity.FieldSchemaJSON) ?? null
                : null);
        const rawDefaultScopes = server?.defaultScopes ?? oauthCfg?.defaultScopes ?? '';
        const defaultScopes = rawDefaultScopes
            ? rawDefaultScopes
                  .split(/[\s,]+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
            : [];
        const availableScopes =
            server?.availableScopes ?? oauthCfg?.availableScopes ?? fieldSchema?.availableScopes ?? [];
        const enabledForOrg = server?.enabledForOrg ?? Boolean(entity.IsEnabledForOrg);
        const policyAllowed = server?.policyAllowed ?? true;
        const isSecret = entity.AuthFlow === 'API Key' || entity.AuthFlow === 'Personal Access Token';
        const configured = server?.configured ?? (isSecret ? Boolean(fieldSchema?.fields?.length) : false);
        const available = server?.available ?? (enabledForOrg && policyAllowed && configured);
        return {
            TypeId: entity.ID,
            Name: entity.Name,
            Code: entity.Code,
            Category: entity.Category,
            Description: entity.Description ?? null,
            IconClass: sanitizeSafeIconClass(entity.IconClass ?? server?.iconClass, 'fa-solid fa-plug'),
            LogoURL: sanitizeSafeLogoUrl(entity.LogoURL ?? server?.logoUrl),
            AuthFlow: entity.AuthFlow,
            AllowMultiplePerUser: Boolean(entity.AllowMultiplePerUser),
            EnabledForOrg: enabledForOrg,
            PolicyAllowed: policyAllowed,
            PolicyBlockedReason: server?.policyBlockedReason ?? null,
            Configured: configured,
            Available: available,
            FieldSchema: fieldSchema,
            DefaultScopes: defaultScopes,
            AvailableScopes: availableScopes,
            Status: entity.Status,
        };
    }

    private async fetchProviderAvailability(
        provider: IMetadataProvider,
        providerCode: string
    ): Promise<ProviderAvailabilityDto | null> {
        const conn = this.ResolveApiConnection(provider);
        if (!conn || typeof fetch !== 'function') {
            return null;
        }
        try {
            const resp = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/providers`, {
                method: 'GET',
                credentials: 'include',
                headers: { Authorization: `Bearer ${conn.Token}`, Accept: 'application/json' },
            });
            if (!resp.ok) {
                return null;
            }
            const body = (await resp.json()) as { providers?: ProviderAvailabilityDto[] } | null;
            const needle = providerCode.trim().toLowerCase();
            return (
                (body?.providers ?? []).find((p) => (p.code ?? '').trim().toLowerCase() === needle) ??
                null
            );
        } catch {
            return null;
        }
    }

    private resolveProviderScopes(
        typeRow: MJUserConnectedAccountTypeEntity | null,
        availability: ProviderAvailabilityDto | null,
        requestedScopes: readonly string[]
    ): ConnectedAccountScopeItem[] {
        const fromType = parseScopesFromOAuthConfig(typeRow?.OAuthConfigJSON);
        if (fromType.length > 0) {
            return fromType;
        }
        if (availability?.availableScopes && availability.availableScopes.length > 0) {
            return availability.availableScopes
                .filter((s) => Boolean(s.scope))
                .map((s) => ({
                    Scope: s.scope!,
                    Label: s.label || s.scope!,
                    Description: s.description ?? null,
                }));
        }
        return requestedScopes.map((s) => ({ Scope: s, Label: s }));
    }

    private selectBestAccount(
        accounts: readonly MJUserConnectedAccountEntity[],
        accountTypeId: string | null,
        preferredAccountId?: string
    ): MJUserConnectedAccountEntity | null {
        if (preferredAccountId) {
            const exact = accounts.find((a) => UUIDsEqual(a.ID, preferredAccountId));
            if (exact) {
                return exact;
            }
        }
        const matching = accountTypeId
            ? accounts.filter((a) => UUIDsEqual(a.TypeID, accountTypeId))
            : [];
        if (matching.length === 0) {
            return null;
        }
        return (
            matching.find((a) => (a.Status ?? '').toLowerCase() === 'connected') ??
            matching.find((a) => (a.Status ?? '').toLowerCase() !== 'disconnected') ??
            null
        );
    }

    private awaitPopupCompletion(args: {
        Popup: Window;
        TargetUrl: string;
        ExpectedOrigin: string;
        Conn: ConnectedAccountsApiConnection;
        ProviderCode: string;
    }): Promise<ConnectedAccountOAuthPopupResult> {
        return new Promise((resolve) => {
            let settled = false;
            let pollTimer: ReturnType<typeof setInterval> | null = null;

            const cleanup = (): void => {
                window.removeEventListener('message', onMessage);
                if (pollTimer !== null) {
                    clearInterval(pollTimer);
                    pollTimer = null;
                }
            };

            const finish = (result: ConnectedAccountOAuthPopupResult): void => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                resolve(result);
            };

            const onMessage = (event: MessageEvent): void => {
                if (event.origin !== args.ExpectedOrigin || event.source !== args.Popup) {
                    return;
                }
                const payload = event.data as OAuthPopupPostMessageDto | null;
                if (!payload || payload.type !== 'mj-connected-account-oauth-complete') {
                    return;
                }
                if (
                    args.ProviderCode &&
                    ((payload.typeCode && payload.typeCode.toLowerCase() !== args.ProviderCode.toLowerCase()) ||
                        (payload.slug && payload.slug.toLowerCase() !== args.ProviderCode.toLowerCase()))
                ) {
                    return;
                }
                cleanup();
                if (payload.status === 'error') {
                    finish({ Success: false, ErrorMessage: payload.error || 'OAuth authorization was denied.' });
                    return;
                }
                if (payload.status === 'pending_completion' && payload.code && payload.state) {
                    void this.completeOAuth(args.Conn, args.ProviderCode, payload.code, payload.state).then(finish);
                    return;
                }
                if (payload.status === 'connected') {
                    finish({ Success: true });
                    return;
                }
                finish({ Success: false, ErrorMessage: 'Unexpected OAuth callback payload.' });
            };

            window.addEventListener('message', onMessage);
            pollTimer = setInterval(() => {
                try {
                    if (args.Popup.closed) {
                        finish({
                            Success: false,
                            Cancelled: true,
                            ErrorMessage: 'Authorization window was closed before completing.',
                        });
                    }
                } catch {
                    finish({
                        Success: false,
                        Cancelled: true,
                        ErrorMessage: 'Authorization window closed unexpectedly.',
                    });
                }
            }, OAUTH_POPUP_POLL_MS);

            args.Popup.location.href = args.TargetUrl;
        });
    }

    private async completeOAuth(
        conn: ConnectedAccountsApiConnection,
        providerCode: string,
        code: string,
        state: string
    ): Promise<ConnectedAccountOAuthPopupResult> {
        try {
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(providerCode)}/complete`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        Authorization: `Bearer ${conn.Token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: JSON.stringify({ code, state }),
                }
            );
            const body = (await resp.json().catch(() => null)) as OAuthCompleteResponseDto | null;
            if (!resp.ok || !body?.success) {
                return {
                    Success: false,
                    ErrorMessage: body?.errorMessage || body?.error || `Failed to complete OAuth (${resp.status}).`,
                };
            }
            return {
                Success: true,
                ConnectedAccountId: body.connectedAccountId ?? null,
                ExternalEmail: body.externalEmail ?? null,
            };
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : 'Unable to complete OAuth authorization.',
            };
        }
    }
}

function sanitizeSafeIconClass(raw: string | null | undefined, fallback: string): string {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return fallback;
    }
    return ValidateConnectedAccountIconClass(trimmed) === null ? trimmed : fallback;
}

function sanitizeSafeLogoUrl(raw: string | null | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return null;
    }
    return ValidateConnectedAccountLogoUrl(trimmed) === null ? trimmed : null;
}
