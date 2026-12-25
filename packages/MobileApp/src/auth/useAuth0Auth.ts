import { useCallback } from 'react';
import { useAuthRequest, ResponseType } from 'expo-auth-session';
import { AssertAuth0Configured, Env, IsAuth0Configured } from '@/config/env';
import {
    ExchangeAuth0Code,
    GetAuth0Discovery,
    GetAuth0RedirectUri,
    MergeMandatoryAuth0Scopes,
    SignInWithAuth0Provider,
    type Auth0ProviderConfig,
    type Auth0Tokens,
} from '@/auth/auth0';

/**
 * React hook for the Auth0 login flow. Supports both build-time `Env.auth0*`
 * configuration and dynamic per-workspace Auth0 configs discovered via `GET /auth/providers`.
 */
export function UseAuth0Auth() {
    const configured = IsAuth0Configured();
    const discovery = configured ? GetAuth0Discovery() : null;
    const [request, , promptAsync] = useAuthRequest(
        {
            clientId: Env.auth0ClientId,
            scopes: MergeMandatoryAuth0Scopes(Env.auth0Scopes),
            redirectUri: GetAuth0RedirectUri(),
            responseType: ResponseType.Code,
            usePKCE: true,
        },
        discovery,
    );

    const signIn = useCallback(
        async (configOverride?: Partial<Auth0ProviderConfig>, serverUrl?: string): Promise<Auth0Tokens> => {
            if (configOverride && (configOverride.Domain || configOverride.ClientId)) {
                return SignInWithAuth0Provider(configOverride, serverUrl);
            }
            AssertAuth0Configured();
            if (!request) {
                throw new Error('Auth request is still initializing — try again in a moment.');
            }
            const result = await promptAsync();
            if (result.type !== 'success') {
                const reason = result.type === 'error' ? result.error?.message : result.type;
                throw new Error(`Sign-in cancelled or failed: ${reason ?? 'unknown'}`);
            }
            const code = result.params.code;
            if (!code) throw new Error('No auth code returned by Auth0.');
            const verifier = request.codeVerifier;
            if (!verifier) throw new Error('PKCE code verifier missing.');
            return ExchangeAuth0Code(code, verifier, undefined, serverUrl);
        },
        [request, promptAsync],
    );

    return { signIn, ready: configured && !!request, configured };
}

/** @deprecated Use {@link UseAuth0Auth}. */
export function useAuth0Auth() {
    return UseAuth0Auth();
}
