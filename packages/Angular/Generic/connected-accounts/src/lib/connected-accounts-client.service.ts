import { Injectable } from '@angular/core';
import type { RequestBindingCommand } from '@memberjunction/ai-core-plus';
import {
    ParseStrictBindingAllowedScopes,
    ValidateAllowedScopes,
    type BindingChangeOperation,
    type BindingRequestAccountInfo,
    type BindingRequestCardModel,
    type BindingRequestProviderInfo,
    type BindingTargetDescriptor,
    type ConnectedAccountDescriptor,
    type ConnectedAccountScopeItem,
    type TargetBindingState,
    type BatchCommitResult,
} from '@memberjunction/connected-accounts-core';
import {
    ResolveMJAPIURL,
    RunView,
    type IMetadataProvider,
} from '@memberjunction/core';
import type {
    MJAIAgentEntity,
    MJApplicationEntity,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IndexByUUID,
    NormalizeUUID,
    TrimTrailingSlashes,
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
    ConnectedAccountId?: string | null;
    ExternalEmail?: string | null;
    ErrorMessage?: string;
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
    availableScopes?: Array<{ scope?: string; label?: string; description?: string }>;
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
        if (user.Type === 'Owner') {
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
                        finish({ Success: false, ErrorMessage: 'Authorization window was closed before completing.' });
                    }
                } catch {
                    finish({ Success: false, ErrorMessage: 'Authorization window closed unexpectedly.' });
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
