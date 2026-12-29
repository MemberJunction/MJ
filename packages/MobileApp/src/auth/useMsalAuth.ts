import { useCallback } from 'react';
import { useAuthRequest, ResponseType } from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { AssertMsalConfigured, Env, IsMsalConfigured } from '@/config/env';
import {
    ExchangeCodeForTokens,
    GetDiscovery,
    GetRedirectUri,
    MergeMandatoryMsalScopes,
    SignInWithMsalProvider,
    type MJAuthTokens,
    type MsalProviderConfig,
} from '@/auth/msal';

// Complete any pending Chrome Custom Tabs / web-browser auth session when the app resumes on Android/Web.
WebBrowser.maybeCompleteAuthSession();

/**
 * React hook wrapping the MSAL/Azure AD OAuth flow. Supports both build-time `Env.msal*`
 * configuration and dynamic per-workspace configs discovered via `GET /auth/providers`.
 */
export function UseMsalAuth() {
    const configured = IsMsalConfigured();
    const discovery = configured ? GetDiscovery() : null;
    const [request, , promptAsync] = useAuthRequest(
        {
            clientId: Env.msalClientId,
            scopes: MergeMandatoryMsalScopes(Env.msalScopes),
            redirectUri: GetRedirectUri(),
            responseType: ResponseType.Code,
            usePKCE: true,
        },
        discovery,
    );

    const signIn = useCallback(
        async (configOverride?: Partial<MsalProviderConfig>, serverUrl?: string): Promise<MJAuthTokens> => {
            if (configOverride && (configOverride.Authority || configOverride.ClientId)) {
                return SignInWithMsalProvider(configOverride, serverUrl);
            }
            AssertMsalConfigured();
            if (!request) {
                throw new Error('Auth request is still initializing — try again in a moment.');
            }
            const result = await promptAsync();
            if (result.type !== 'success') {
                const reason = result.type === 'error' ? result.error?.message : result.type;
                throw new Error(`Sign-in cancelled or failed: ${reason ?? 'unknown'}`);
            }
            const code = result.params.code;
            if (!code) throw new Error('No auth code returned by the provider.');
            const verifier = request.codeVerifier;
            if (!verifier) throw new Error('PKCE code verifier missing — auth request not configured correctly.');
            return ExchangeCodeForTokens(code, verifier, undefined, serverUrl);
        },
        [request, promptAsync],
    );

    return { signIn, ready: configured && !!request, configured };
}

/** @deprecated Use {@link UseMsalAuth}. */
export function useMsalAuth() {
    return UseMsalAuth();
}
