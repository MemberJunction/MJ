import { type IMetadataProvider, Metadata, ResolveMJAPIURL } from '@memberjunction/core';
import { RegisterClass, TrimTrailingSlashes } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
    BaseActionableCommandHandler,
    type UICommandExecutionContext,
    type UICommandExecutionResult,
} from '@memberjunction/ng-conversations';

/** ClassFactory handler registration key for inline chat OAuth incremental consent popups. */
export const CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY = 'connected-accounts:oauth-consent';

/** Standard OAuth consent popup window width in CSS pixels. */
const DEFAULT_OAUTH_POPUP_WIDTH_PX = 600;
/** Standard OAuth consent popup window height in CSS pixels. */
const DEFAULT_OAUTH_POPUP_HEIGHT_PX = 720;
/** Fallback viewport width used when `window.screen.width` is unavailable in headless environments. */
const FALLBACK_SCREEN_WIDTH_PX = 1280;
/** Fallback viewport height used when `window.screen.height` is unavailable in headless environments. */
const FALLBACK_SCREEN_HEIGHT_PX = 800;
/** Maximum character length allowed for an OAuth consent authorization URL before popup launch. */
const MAX_AUTHORIZE_URL_LENGTH = 4096;
/** Maximum character length allowed for an AEAD-wrapped `/start-redirect?ticket=...` launch URL. */
const MAX_LAUNCH_URL_LENGTH = 8192;
/** Polling interval (ms) to detect manual user dismissal of the OAuth consent popup window. */
const OAUTH_CONSENT_POPUP_CLOSE_POLL_MS = 400;
/** Named browser window target reused by inline OAuth consent popups. */
const OAUTH_CONSENT_POPUP_WINDOW_NAME = 'mj-oauth-consent';

interface ConnectedAccountApiConnection {
    BaseUrl: string;
    Token: string;
}

interface OAuthConsentPopupPayload {
    type?: string;
    typeCode?: string;
    slug?: string;
    status?: 'pending_completion' | 'connected' | 'error';
    code?: string | null;
    state?: string | null;
    error?: string | null;
}

function readOptionalStringParam(
    params: Record<string, unknown> | undefined,
    key: string
): string | null {
    const raw = params?.[key];
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readRequestedScopesParam(params: Record<string, unknown> | undefined): string[] {
    const raw = params?.['requestedScopes'];
    if (!Array.isArray(raw)) {
        return [];
    }
    const scopes: string[] = [];
    for (const item of raw) {
        if (typeof item === 'string') {
            const trimmed = item.trim();
            if (trimmed.length > 0) {
                scopes.push(trimmed);
            }
        }
    }
    return scopes;
}

function resolveApiConnection(provider: IMetadataProvider): ConnectedAccountApiConnection | null {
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

function parseUrlOriginSafe(url: string): string | null {
    try {
        const baseHref = typeof window !== 'undefined' ? window.location.href : undefined;
        const parsed = new URL(url, baseHref);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function validateOAuthAuthorizeUrl(rawUrl: string | null | undefined): string | null {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed || trimmed.length > MAX_AUTHORIZE_URL_LENGTH) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

function validateOAuthLaunchUrl(
    rawUrl: string | null | undefined,
    expectedOrigin: string,
    expectedTypeCode: string
): string | null {
    const trimmed = (rawUrl ?? '').trim();
    const cleanCode = expectedTypeCode.trim().toLowerCase();
    if (!trimmed || trimmed.length > MAX_LAUNCH_URL_LENGTH || !cleanCode) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (parsed.username || parsed.password) {
            return null;
        }
        if (parsed.origin.toLowerCase() !== expectedOrigin.toLowerCase()) {
            return null;
        }
        const rawPath = parsed.pathname.toLowerCase();
        const encodedSuffix = `/oauth/connected-accounts/${encodeURIComponent(cleanCode).toLowerCase()}/start-redirect`;
        const plainSuffix = `/oauth/connected-accounts/${cleanCode}/start-redirect`;
        if (!rawPath.endsWith(encodedSuffix) && !rawPath.endsWith(plainSuffix)) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

async function startOAuthFlow(
    conn: ConnectedAccountApiConnection,
    typeCode: string,
    body: {
        Origin: string;
        AccountId: string | null;
        Label: string | null;
        RequestedScopes?: readonly string[];
    }
): Promise<{ AuthorizeUrl: string; LaunchUrl: string | null }> {
    const payload: Record<string, unknown> = {
        origin: body.Origin,
        accountId: body.AccountId,
        label: body.Label,
    };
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
        throw new Error(data.errorMessage || `Unable to start ${typeCode} connection flow.`);
    }
    return {
        AuthorizeUrl: data.authorizeUrl,
        LaunchUrl: data.launchUrl ?? null,
    };
}

async function completePendingOAuthConnection(params: {
    BaseUrl: string;
    Token: string;
    TypeCode: string;
    Code: string;
    State: string;
}): Promise<{
    Success: boolean;
    ConnectedAccountId: string | null;
    ExternalEmail: string | null;
    ErrorMessage?: string;
}> {
    const resp = await fetch(
        `${params.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(params.TypeCode)}/complete`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${params.Token}`,
            },
            body: JSON.stringify({ code: params.Code, state: params.State }),
        }
    );
    const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        connectedAccountId?: string | null;
        externalEmail?: string | null;
        errorMessage?: string;
    };
    if (!resp.ok || !data.success) {
        return {
            Success: false,
            ConnectedAccountId: null,
            ExternalEmail: null,
            ErrorMessage: data.errorMessage,
        };
    }
    return {
        Success: true,
        ConnectedAccountId: data.connectedAccountId ?? null,
        ExternalEmail: data.externalEmail ?? null,
    };
}

/**
 * Pluggable L3 shell handler registered under `'connected-accounts:oauth-consent'` that handles
 * generic `invoke:handler` commands emitted by communication actions when a user's connected
 * OAuth account is missing scopes, expired, or needs re-authentication.
 *
 * Lives in eager `@memberjunction/ng-explorer-core` (included in both `@memberjunction/ng-bootstrap`
 * and `@memberjunction/ng-bootstrap-lite`) so inline OAuth buttons in Chat always work on first load
 * without requiring lazy dashboard bundles to have been visited first.
 *
 * Security & browser-compatibility invariants:
 * 1. Opens the popup window (`window.open('about:blank', 'mj-oauth-consent', ...)`)
 *    **synchronously BEFORE any `await`** so Chrome and Safari popup blockers never suppress it.
 * 2. Closes the popup immediately if `POST /oauth/connected-accounts/:typeCode/start` or URL
 *    validation fails so no blank window is ever stranded.
 * 3. Validates `launchUrl` (first-party `start-redirect`) and `authorizeUrl` (`https:` only),
 *    verifies `event.origin === expectedOrigin && event.source === popup` on `postMessage`,
 *    and exchanges `{ code, state }` via authenticated `POST /oauth/connected-accounts/:typeCode/complete`.
 */
@RegisterClass(BaseActionableCommandHandler, CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY)
export class ConnectedAccountOAuthConsentCommandHandler extends BaseActionableCommandHandler {
    public async Execute(context: UICommandExecutionContext): Promise<UICommandExecutionResult> {
        const params = context.Command.params;
        const accountTypeCode =
            readOptionalStringParam(params, 'accountTypeCode') ??
            readOptionalStringParam(params, 'providerSlug');
        if (!accountTypeCode) {
            return {
                Success: false,
                Message: 'Missing required accountTypeCode for OAuth consent.',
            };
        }

        const requestedScopes = readRequestedScopesParam(params);
        const accountId = readOptionalStringParam(params, 'accountId');
        const label = readOptionalStringParam(params, 'label');

        const provider =
            context.Provider ??
            Metadata.Provider; // global-provider-ok: fallback when UICommandExecutionContext.Provider is unset
        const conn = provider ? resolveApiConnection(provider) : null;
        if (!conn) {
            return {
                Success: false,
                Message: 'Unable to locate an active MJAPI connection for OAuth authorization.',
            };
        }

        const expectedOrigin = parseUrlOriginSafe(conn.BaseUrl);
        if (!expectedOrigin) {
            return {
                Success: false,
                Message: 'Invalid MJAPI base URL configuration for OAuth authorization.',
            };
        }

        // Open popup synchronously inside the user click turn BEFORE awaiting fetch so Safari/Chrome
        // popup blockers never block it.
        const screenWidth =
            typeof window.screen?.width === 'number' ? window.screen.width : FALLBACK_SCREEN_WIDTH_PX;
        const screenHeight =
            typeof window.screen?.height === 'number' ? window.screen.height : FALLBACK_SCREEN_HEIGHT_PX;
        const left = Math.max(0, Math.round((screenWidth - DEFAULT_OAUTH_POPUP_WIDTH_PX) / 2));
        const top = Math.max(0, Math.round((screenHeight - DEFAULT_OAUTH_POPUP_HEIGHT_PX) / 2));
        const popup = window.open(
            'about:blank',
            OAUTH_CONSENT_POPUP_WINDOW_NAME,
            `width=${DEFAULT_OAUTH_POPUP_WIDTH_PX},height=${DEFAULT_OAUTH_POPUP_HEIGHT_PX},left=${left},top=${top},popup=yes`
        );
        if (!popup) {
            return {
                Success: false,
                Message: 'Authorization popup was blocked by your browser. Please allow popups and try again.',
            };
        }

        let targetUrl: string;
        try {
            const started = await startOAuthFlow(conn, accountTypeCode, {
                Origin: window.location.origin,
                AccountId: accountId,
                Label: label,
                RequestedScopes: requestedScopes.length > 0 ? requestedScopes : undefined,
            });
            const safeAuthorizeUrl = validateOAuthAuthorizeUrl(started.AuthorizeUrl);
            if (!safeAuthorizeUrl) {
                throw new Error('Server returned an unsafe OAuth authorization URL.');
            }
            if (started.LaunchUrl) {
                const safeLaunchUrl = validateOAuthLaunchUrl(
                    started.LaunchUrl,
                    expectedOrigin,
                    accountTypeCode
                );
                if (!safeLaunchUrl) {
                    throw new Error('Server returned an untrusted OAuth launch URL.');
                }
                targetUrl = safeLaunchUrl;
            } else {
                targetUrl = safeAuthorizeUrl;
            }
        } catch (error) {
            try {
                popup.close();
            } catch {
                // Best-effort popup cleanup
            }
            return {
                Success: false,
                Message:
                    error instanceof Error
                        ? error.message
                        : `Failed to start OAuth authorization for '${accountTypeCode}'.`,
            };
        }

        return this.awaitPopupCompletion({
            Popup: popup,
            TargetUrl: targetUrl,
            ExpectedOrigin: expectedOrigin,
            AccountTypeCode: accountTypeCode,
            BaseUrl: conn.BaseUrl,
            Token: conn.Token,
        });
    }

    private awaitPopupCompletion(args: {
        Popup: Window;
        TargetUrl: string;
        ExpectedOrigin: string;
        AccountTypeCode: string;
        BaseUrl: string;
        Token: string;
    }): Promise<UICommandExecutionResult> {
        return new Promise<UICommandExecutionResult>((resolve) => {
            let settled = false;
            let pollTimer: ReturnType<typeof setInterval> | null = null;

            const cleanup = (): void => {
                window.removeEventListener('message', onMessage);
                if (pollTimer !== null) {
                    clearInterval(pollTimer);
                    pollTimer = null;
                }
            };

            const finish = (result: UICommandExecutionResult): void => {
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
                const payload = event.data as OAuthConsentPopupPayload | null;
                if (!payload || payload.type !== 'mj-connected-account-oauth-complete') {
                    return;
                }
                if (
                    (payload.typeCode && payload.typeCode.toLowerCase() !== args.AccountTypeCode.toLowerCase()) ||
                    (payload.slug && payload.slug.toLowerCase() !== args.AccountTypeCode.toLowerCase())
                ) {
                    return;
                }

                cleanup();

                if (payload.status === 'error') {
                    finish({
                        Success: false,
                        Message: payload.error || 'OAuth authorization was denied or failed.',
                    });
                    return;
                }

                if (payload.status === 'pending_completion' && payload.code && payload.state) {
                    void completePendingOAuthConnection({
                        BaseUrl: args.BaseUrl,
                        Token: args.Token,
                        TypeCode: args.AccountTypeCode,
                        Code: payload.code,
                        State: payload.state,
                    })
                        .then((completed) => {
                            if (!completed.Success) {
                                finish({
                                    Success: false,
                                    Message:
                                        completed.ErrorMessage ||
                                        'Unable to complete OAuth authorization. Please try again.',
                                });
                                return;
                            }
                            finish({
                                Success: true,
                                CompletedLabel: 'Permissions Granted',
                                ShouldTriggerFollowUp: true,
                                Data: {
                                    connectedAccountId: completed.ConnectedAccountId,
                                    externalEmail: completed.ExternalEmail,
                                },
                            });
                        })
                        .catch((err: unknown) => {
                            finish({
                                Success: false,
                                Message:
                                    err instanceof Error
                                        ? err.message
                                        : 'Unable to complete OAuth authorization.',
                            });
                        });
                    return;
                }

                if (payload.status === 'connected') {
                    finish({
                        Success: true,
                        CompletedLabel: 'Permissions Granted',
                        ShouldTriggerFollowUp: true,
                    });
                    return;
                }

                finish({
                    Success: false,
                    Message: 'Unexpected OAuth callback payload received.',
                });
            };

            window.addEventListener('message', onMessage);

            pollTimer = setInterval(() => {
                try {
                    if (args.Popup.closed) {
                        finish({
                            Success: false,
                            Message: 'Authorization window was closed before permissions were granted.',
                        });
                    }
                } catch {
                    finish({
                        Success: false,
                        Message: 'Authorization window closed unexpectedly.',
                    });
                }
            }, OAUTH_CONSENT_POPUP_CLOSE_POLL_MS);

            // Navigate AFTER listeners are attached so a fast redirect/callback can never race us.
            args.Popup.location.href = args.TargetUrl;
        });
    }
}

/** Tree-shaking guard ensuring `@RegisterClass` side-effect is retained in production bundles. */
export function LoadConnectedAccountOAuthConsentCommandHandler(): void {
    // Intentionally empty: referencing this function retains the class registration side-effect.
}
